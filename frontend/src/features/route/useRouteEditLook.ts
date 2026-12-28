import { useTranslations } from "next-intl";
import { useMemo } from "react";

import type { RouteRange } from "@/features/route/routeOverlay";
import type { EditOption, RouteEditPanelProps } from "@/features/route/useRouteEdit";
import { useIsMobile } from "@/hooks/useIsMobile";
import { haversineKm } from "@/lib/geoDistance";
import type { RouteEditLook } from "@/lib/mapDisplay/routeEditLook";
import { routeStretches, routeTrack, trackBetween } from "@/lib/routeDistance";

type LngLat = readonly [number, number];

/** 囲む所がこれより短ければ、線をこの長さ（km）だけ前後へ伸ばす。寄り道を外しただけの変更は長さが無く、そのままでは線にならない。 */
const RING_EDGE_KM = 0.01;
/** 候補の札の位置を探すときに、候補1つの範囲から等間隔に取る点の数。 */
const TAG_SAMPLES = 100;

const pathOf = ({ route, loKm, hiKm }: RouteRange) => trackBetween(routeTrack(route.segments), loKm, hiKm);

/** ルートの始まりから`km`の地点。 */
const pointOn = (track: ReturnType<typeof routeTrack>, km: number): LngLat =>
  trackBetween(track, 0, km).at(-1) ?? track[0].from;

const kmBetween = (a: LngLat, b: LngLat) =>
  haversineKm({ longitude: a[0], latitude: a[1] }, { longitude: b[0], latitude: b[1] });

/** 候補ごとの、名前の札を置く地点。ほかの候補の線から一番離れた所にして、札がどの線のものかを読めるようにする。 */
function tagSpots(options: readonly EditOption[]): LngLat[] {
  const samples = options.map(({ range: { route, loKm, hiKm } }) => {
    const track = routeTrack(route.segments);
    const stepKm = (hiKm - loKm) / (TAG_SAMPLES + 1);
    return Array.from({ length: TAG_SAMPLES }, (_, i) => pointOn(track, loKm + stepKm * (i + 1)));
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
  return routeStretches(route.segments).flatMap(({ segment, startKm, endKm }) => {
    const [fromKm, toKm] = [Math.max(loKm, startKm), Math.min(hiKm, endKm)];
    return fromKm < toKm ? [{ segment, path: trackBetween(track, fromKm, toKm), faded }] : [];
  });
}

/** 見せているルートの、見比べる範囲だけをそのまま、残りと選んでいない候補を薄めて描く。 */
function segmentsOf(range: RouteRange, options: readonly EditOption[] | null, chosen: EditOption | null) {
  const { route, loKm, hiKm } = range;
  return [
    ...(options ?? []).filter((option) => option !== chosen).flatMap((option) => drawn(option.range, true)),
    ...drawn({ route, loKm: 0, hiKm: loKm }, true),
    ...drawn({ route, loKm: hiKm, hiKm: Infinity }, true),
    ...drawn(range, false),
  ];
}

/** ルート編集の間の地図の見え方。編集していなければ（`panel`がnull）null。 */
export function useRouteEditLook(panel: RouteEditPanelProps | null): RouteEditLook | null {
  const t = useTranslations("route.edit");
  const { range, options, chosen, spots, edits, drawing, open, focus, onChoose, onFocus } =
    panel ?? ({} as Partial<RouteEditPanelProps>);
  // ルート全体が変わる候補は線がほとんど重なり、札の置き所が無い。
  const nameSpots = useMemo(() => (!options || options[0].whole ? [] : tagSpots(options)), [options]);
  // 難所の番号は板の中身と合わせて読むので、スマホの板をたたんでいる間は出さない（PC の面はいつも開いている）。
  const isMobile = useIsMobile();
  const numbered = open || !isMobile;
  return useMemo(() => {
    if (!range || !spots || !edits || !onChoose || !onFocus) return null;
    const track = routeTrack(range.route.segments);
    const marked = [
      ...spots.map(({ start_km, end_km }, i) => ({ text: i + 1, km: [start_km, end_km] })),
      // 候補が並ぶ間は、難所だけにする。
      ...(options ? [] : edits.map(({ after }, i) => ({ text: t("edited", { number: String(i + 1) }), km: after }))),
    ].map(({ text, km: [from, to] }) => {
      const edge = to - from < RING_EDGE_KM ? RING_EDGE_KM : 0;
      // 長さの無い所でも、その地点に置く。
      return { text, at: pointOn(track, (from + to) / 2), path: trackBetween(track, from - edge, to + edge) };
    });
    const shown = drawing || !numbered ? [] : marked;
    return {
      segments: segmentsOf(range, options ?? null, chosen ?? null),
      options: (options ?? []).map((option) => ({ id: option.shape.current.id, path: pathOf(option.range) })),
      onOptionSelect: onChoose,
      ringed: shown[focus ?? -1]?.path ?? null,
      tags: [
        ...(drawing ? [] : nameSpots).map((at, i) => {
          const { name, shape } = options![i];
          const { id } = shape.current;
          return { key: id, at, text: name, pressed: options![i] === chosen, onPress: () => onChoose(id) };
        }),
        // 番号は、ルートが替わるたびに置き直して、いつも名前の札の上に重ねる。
        ...shown.map(({ at, text }, i) => ({
          key: `${range.route.id} ${i}`,
          at,
          text,
          pressed: focus === i,
          onPress: () => onFocus(i),
        })),
      ],
    };
  }, [range, options, chosen, spots, edits, drawing, numbered, focus, nameSpots, onChoose, onFocus, t]);
}
