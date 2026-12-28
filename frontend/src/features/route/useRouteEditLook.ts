import { useTranslations } from "next-intl";
import { useMemo } from "react";

import type { RouteRange } from "@/features/route/routeOverlay";
import type { EditOption, RouteEdit } from "@/features/route/useRouteEdit";
import { useIsMobile } from "@/hooks/useIsMobile";
import { haversineKm } from "@/lib/geoDistance";
import type { RouteEditLook, RouteEditTag } from "@/lib/mapDisplay/routeEditLook";
import { routeStretches, routeTrack, trackBetween } from "@/lib/routeDistance";
import type { HardSpot } from "@/types/route";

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
    return Array.from({ length: TAG_SAMPLES }, (_, i) => {
      const km = loKm + ((hiKm - loKm) * (i + 1)) / (TAG_SAMPLES + 1);
      return pointOn(track, km);
    });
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

/** ルート編集の間の地図の見え方。編集していなければ（`range`がnull）null。 */
export function useRouteEditLook({
  range,
  options,
  chosen,
  spots,
  edits,
  drawing,
  open,
  focus,
  onChoose,
  onFocus,
}: {
  /** 見せているルートの、見比べる範囲。 */
  range: RouteRange | null;
  options: readonly EditOption[] | null;
  chosen: EditOption | null;
  spots: readonly HardSpot[];
  edits: readonly RouteEdit[];
  drawing: boolean;
  open: boolean;
  focus: number | null;
  onChoose: (routeId: string) => void;
  onFocus: (index: number) => void;
}): RouteEditLook | null {
  const t = useTranslations("route.edit");
  const segments = useMemo(
    () => (range === null ? null : segmentsOf(range, options, chosen)),
    [range, options, chosen],
  );
  const lines = useMemo(
    () => (options ?? []).map((option) => ({ id: option.shape.current.id, path: pathOf(option.range) })),
    [options],
  );
  // ルート全体が変わる候補は線がほとんど重なり、札の置き所が無い。
  const nameTags = useMemo(
    () =>
      options === null || options[0].whole
        ? []
        : tagSpots(options).map((at, i) => ({ at, id: options[i].shape.current.id, name: options[i].name })),
    [options],
  );
  // 難所の番号は板の中身と合わせて読むので、スマホの板をたたんでいる間は出さない（PC の面はいつも開いている）。
  const isMobile = useIsMobile();
  const marked = useMemo(() => {
    if (range === null || (isMobile && !open)) return [];
    const track = routeTrack(range.route.segments);
    return [
      ...spots.map(({ start_km: startKm, end_km: endKm }, i) => ({ startKm, endKm, text: i + 1 })),
      ...edits.map((edit, i) => ({ ...edit, text: t("edited", { number: String(i + 1) }) })),
    ].map(({ startKm, endKm, text }) => {
      const edge = endKm - startKm < RING_EDGE_KM ? RING_EDGE_KM : 0;
      const path = trackBetween(track, startKm - edge, endKm + edge);
      // 長さの無い所でも、その地点に置く。
      return { path, text, at: pointOn(track, (startKm + endKm) / 2) };
    });
  }, [range, open, isMobile, spots, edits, t]);
  const chosenId = chosen?.shape.current.id ?? null;
  return useMemo(() => {
    if (segments === null) return null;
    const tags: RouteEditTag[] = drawing
      ? []
      : [
          ...nameTags.map(({ at, id, name }) => ({
            key: id,
            at,
            text: name,
            pressed: id === chosenId,
            onPress: () => onChoose(id),
          })),
          ...marked.map(({ at, text }, index) => ({
            key: String(index),
            at,
            text,
            pressed: focus === index,
            onPress: () => onFocus(index),
          })),
        ];
    return {
      segments,
      options: lines,
      onOptionSelect: onChoose,
      ringed: drawing || focus === null ? null : (marked[focus]?.path ?? null),
      tags,
    };
  }, [segments, lines, nameTags, marked, chosenId, drawing, focus, onChoose, onFocus]);
}
