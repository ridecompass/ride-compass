import { useTranslations } from "next-intl";
import { useMemo } from "react";

import { useHardSpotWords } from "@/features/route/RouteEditPanel/useHardSpotWords";
import type { RouteRange } from "@/features/route/routeOverlay";
import type { EditOption, RouteEditPanelProps } from "@/features/route/useRouteEdit";
import { useIsMobile } from "@/hooks/useIsMobile";
import { haversineKm } from "@/lib/geoDistance";
import type { RouteEditLook } from "@/lib/mapDisplay/routeEditLook";
import { pointAtKm, routeTrack, stretchesBetween, trackBetween } from "@/lib/routeDistance";

type LngLat = readonly [number, number];

/** 囲む所がこれより短ければ、線をこの長さ（km）だけ前後へ伸ばす。寄り道を外しただけの変更は長さが無く、そのままでは線にならない。 */
const RING_EDGE_KM = 0.01;
/** 候補の札の位置を探すときに、候補1つの範囲から等間隔に取る点の数。 */
const TAG_SAMPLES = 100;
const NO_OPTIONS: readonly EditOption[] = [];

const pathOf = ({ route, loKm, hiKm }: RouteRange) => trackBetween(routeTrack(route.segments), loKm, hiKm);

const kmBetween = (a: LngLat, b: LngLat) =>
  haversineKm({ longitude: a[0], latitude: a[1] }, { longitude: b[0], latitude: b[1] });

/** 候補ごとの、名前の札を置く地点。ほかの候補の線から一番離れた所にして、札がどの線のものかを読めるようにする。 */
function tagSpots(options: readonly EditOption[]): LngLat[] {
  const samples = options.map(({ range: { route, loKm, hiKm } }) => {
    const track = routeTrack(route.segments);
    const stepKm = (hiKm - loKm) / (TAG_SAMPLES + 1);
    return Array.from({ length: TAG_SAMPLES }, (_, i) => pointAtKm(track, loKm + stepKm * (i + 1)));
  });
  return samples.map((own, index) => {
    const others = samples.filter((_, i) => i !== index).flat();
    const gapOf = (at: LngLat) => Math.min(...others.map((other) => kmBetween(at, other)));
    return own.map((at) => ({ at, gap: gapOf(at) })).reduce((far, next) => (next.gap > far.gap ? next : far)).at;
  });
}

/** ルートの範囲を、負荷の色で描く区間の並びにする。 */
function drawn({ route, loKm, hiKm }: RouteRange, faded: boolean): RouteEditLook["segments"][number][] {
  const track = routeTrack(route.segments);
  return stretchesBetween(route.segments, loKm, hiKm).map(({ segment, startKm, endKm }) => ({
    segment,
    path: trackBetween(track, startKm, endKm),
    faded,
  }));
}

/** ルート編集の間の地図の見え方。編集していなければ（`panel`がnull）null。 */
export function useRouteEditLook(panel: RouteEditPanelProps | null): RouteEditLook | null {
  const t = useTranslations("route.edit");
  const {
    range,
    options: listed,
    chosen,
    spots,
    edits,
    step,
    open,
    focus,
    onChoose,
    onFocus,
  } = panel ?? ({} as Partial<RouteEditPanelProps>);
  const options = listed ?? NO_OPTIONS;
  const drawing = step === "draw";
  // ルート全体が変わる候補は線がほとんど重なり、札の置き所が無い。
  const nameSpots = useMemo(() => (options.at(0)?.whole ? [] : tagSpots(options)), [options]);
  // 難所の印は板の中身と合わせて読むので、スマホの板をたたんでいる間は出さない（PC の面はいつも開いている）。
  const isMobile = useIsMobile();
  const wordsOf = useHardSpotWords();
  const marking = open || !isMobile;
  return useMemo(() => {
    if (!range || !spots || !edits || !onChoose || !onFocus) return null;
    const track = routeTrack(range.route.segments);
    const marked = [
      ...spots.map((spot) => {
        const { name, amount } = wordsOf(spot);
        return { text: `${name} ${amount}`, kind: spot.kind, km: [spot.start_km, spot.end_km] };
      }),
      // 候補が並ぶ間は、難所だけにする。
      ...(listed
        ? []
        : edits.map(({ after }, i) => ({ text: t("edited", { number: String(i + 1) }), kind: null, km: after }))),
    ].map(({ text, kind, km: [from, to] }) => {
      const edge = to - from < RING_EDGE_KM ? RING_EDGE_KM : 0;
      // 長さの無い所でも、その地点に置く。
      return { text, kind, at: pointAtKm(track, (from + to) / 2), path: trackBetween(track, from - edge, to + edge) };
    });
    const shown = drawing || !marking ? [] : marked;
    return {
      // 見せているルートの、見比べる範囲だけをそのまま、残りと選んでいない候補を薄めて描く。
      segments: [
        ...options.filter((option) => option !== chosen).flatMap((option) => drawn(option.range, true)),
        ...drawn({ ...range, loKm: 0, hiKm: range.loKm }, true),
        ...drawn({ ...range, loKm: range.hiKm, hiKm: Infinity }, true),
        ...drawn(range, false),
      ],
      options: listed
        ? options.map(({ shape, range }) => ({ id: shape.current.id, path: pathOf(range) }))
        : [{ id: range.route.id, path: trackBetween(track, 0, Infinity) }],
      ringed: shown[focus ?? -1]?.path ?? null,
      tags: [
        ...(drawing ? [] : nameSpots).map((at, i) => {
          const { name, shape } = options[i];
          const { id } = shape.current;
          return { key: id, at, text: name, kind: null, pressed: options[i] === chosen, onPress: () => onChoose(id) };
        }),
        // 難所の印は、ルートが替わるたびに置き直して、いつも名前の札の上に重ねる。
        ...shown.map(({ at, text, kind }, i) => ({
          key: `${range.route.id} ${i}`,
          at,
          text,
          kind,
          pressed: focus === i,
          onPress: () => onFocus(i),
        })),
      ],
    };
  }, [range, listed, options, chosen, spots, edits, drawing, marking, focus, nameSpots, onChoose, onFocus, wordsOf, t]);
}
