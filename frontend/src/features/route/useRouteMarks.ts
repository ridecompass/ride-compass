import { useMemo } from "react";

import type { SpotChoice } from "@/features/route/ProfileChart/SpotMarks";
import { useHardSpotWords } from "@/features/route/useHardSpotWords";
import type { RouteMarks } from "@/lib/mapDisplay/routeEditLook";
import { pointAtKm, routeTrack, trackBetween } from "@/lib/routeDistance";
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

/** ルート`route`の難所と、名前の札を置く所`named`を、地図の札と囲む区間にする。`focus`は難所の続きに`named`を数える。ルートが無ければ何も置かない。 */
export function useRouteMarks(
  route: RouteCandidate | null,
  { spots, focus, onFocus }: SpotChoice,
  named: readonly NamedStretch[] = NONE,
): RouteMarks {
  const wordsOf = useHardSpotWords();
  return useMemo(() => {
    if (route === null) return { ringed: null, tags: [] };
    const track = routeTrack(route.segments);
    const marked = [
      ...spots.map((spot) => {
        const { name, amount } = wordsOf(spot);
        return { text: `${name} ${amount}`, kind: spot.kind, km: [spot.start_km, spot.end_km] as const };
      }),
      ...named.map((stretch) => ({ ...stretch, kind: null })),
    ];
    const ringed = focus === null ? undefined : marked.at(focus);
    const edge = ringed && ringed.km[1] - ringed.km[0] < RING_EDGE_KM ? RING_EDGE_KM : 0;
    return {
      ringed: ringed ? trackBetween(track, ringed.km[0] - edge, ringed.km[1] + edge) : null,
      tags: marked.map(({ text, kind, km: [from, to] }, i) => ({
        key: `${route.id} ${i}`,
        at: pointAtKm(track, (from + to) / 2),
        text,
        kind,
        pressed: focus === i,
        onPress: () => onFocus(i),
      })),
    };
  }, [route, spots, focus, onFocus, named, wordsOf]);
}
