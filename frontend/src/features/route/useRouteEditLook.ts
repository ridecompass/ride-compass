import { useTranslations } from "next-intl";
import { useMemo } from "react";

import type { RouteRange } from "@/features/route/routeOverlay";
import type { EditOption, RouteEditPanelProps } from "@/features/route/useRouteEdit";
import { useRouteMarks } from "@/features/route/useRouteMarks";
import { haversineKm } from "@/lib/geoDistance";
import type { RouteEditLook } from "@/lib/mapDisplay/routeEditLook";
import { pointAtKm, routeTrack, stretchesBetween, trackBetween } from "@/lib/routeDistance";

type LngLat = readonly [number, number];

/** 候補の札の位置を探すときに、候補1つの範囲から等間隔に取る点の数。 */
const TAG_SAMPLES = 100;
const NO_OPTIONS: readonly EditOption[] = [];
const NO_SPOTS = { spots: [], focus: [], onFocus: () => {} };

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
  const { range, options: listed, chosen, edits, onChoose } = panel ?? ({} as Partial<RouteEditPanelProps>);
  const options = listed ?? NO_OPTIONS;
  const drawing = panel?.step === "draw";
  // ルート全体が変わる候補は線がほとんど重なり、札の置き所が無い。
  const nameSpots = useMemo(() => (options.at(0)?.whole ? [] : tagSpots(options)), [options]);
  // 候補が並ぶ間は、変更した所の札を出さず、難所だけにする。
  const edited = useMemo(
    () =>
      listed || !edits
        ? []
        : edits.map(({ after }, i) => ({ text: t("edited", { number: String(i + 1) }), km: after })),
    [listed, edits, t],
  );
  const { ringed, tags } = useRouteMarks(range?.route ?? null, panel ?? NO_SPOTS, edited);
  return useMemo(() => {
    if (!range || !onChoose) return null;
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
        : [{ id: range.route.id, path: pathOf({ ...range, loKm: 0, hiKm: Infinity }) }],
      ringed,
      // 難所の印は、いつも名前の札の上に重ねる。
      tags: [
        ...(drawing ? [] : nameSpots).map((at, i) => {
          const { name, shape } = options[i];
          const { id } = shape.current;
          const pressed = options[i] === chosen;
          return { key: id, at, text: name, spot: null, pressed, named: pressed, onPress: () => onChoose(id) };
        }),
        ...(drawing ? [] : tags),
      ],
    };
  }, [range, listed, options, chosen, drawing, nameSpots, onChoose, ringed, tags]);
}
