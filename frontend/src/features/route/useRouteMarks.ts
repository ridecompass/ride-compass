import { useMemo } from "react";

import type { SpotChoice } from "@/features/route/ProfileChart/SpotMarks";
import { useHardSpotAmount } from "@/features/route/useHardSpotAmount";
import type { RouteMarks } from "@/lib/mapDisplay/routeEditLook";
import { pointAtKm, routeTrack, trackBetween, type RouteTrackEdge } from "@/lib/routeDistance";
import type { RouteCandidate } from "@/types/route";

/** 囲む所がこれより短ければ、線をこの長さ（km）だけ前後へ伸ばす。長さの無い所は、そのままでは線にならない。 */
const RING_EDGE_KM = 0.01;

/** 名前の札を置く所。 */
interface NamedStretch {
  readonly text: string;
  /** ルートの上の距離の範囲。 */
  readonly km: readonly [number, number];
}
const NONE: readonly NamedStretch[] = [];

/** ルートの形`track`の上の範囲`from`〜`to`（km）を囲む線。 */
export function ringPath(track: readonly RouteTrackEdge[], [from, to]: NamedStretch["km"]) {
  const edge = to - from < RING_EDGE_KM ? RING_EDGE_KM : 0;
  return trackBetween(track, from - edge, to + edge);
}

/** ルート`route`の難所と、名前の札を置く所`named`を、地図の札と囲む区間にする。`focus`は難所の続きに`named`を数える。ルートが無ければ何も置かない。 */
export function useRouteMarks(
  route: RouteCandidate | null,
  { spots, focus, onFocus }: SpotChoice,
  named: readonly NamedStretch[] = NONE,
): RouteMarks {
  const amountOf = useHardSpotAmount();
  return useMemo(() => {
    if (route === null) return { ringed: [], tags: [] };
    const track = routeTrack(route.segments);
    const marked = [
      ...spots.map((spot) => ({
        text: `${spot.name} ${amountOf(spot)}`.trimEnd(),
        spot,
        km: [spot.start_km, spot.end_km] as const,
      })),
      ...named.map((stretch) => ({ ...stretch, spot: null })),
    ];
    return {
      ringed: focus.map((i) => ringPath(track, marked[i].km)),
      tags: marked.map(({ text, spot, km: [from, to] }, i) => ({
        key: `${route.id} ${i}`,
        at: pointAtKm(track, (from + to) / 2),
        text,
        spot,
        pressed: focus.includes(i),
        named: focus.length === 1 && focus[0] === i,
        onPress: () => onFocus(i),
      })),
    };
  }, [route, spots, focus, onFocus, named, amountOf]);
}
