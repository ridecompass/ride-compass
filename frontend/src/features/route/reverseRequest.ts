import { buildGenerateRequest, type GenerationInput } from "@/features/route/generationRequest";
import { thinnedBandPath } from "@/lib/rideBand";
import { routeEdgeKms } from "@/lib/routeDistance";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import type { Coordinates, RouteCandidate, RouteGenerateRequest } from "@/types/route";

/** 走りたい所の幅（m）。元の道の隣の道も走りたい所に数え、逆に走れない所で近くへ替われるようにする。 */
const REVERSE_BAND_WIDTH_M = 300;
/** 元の道の上へ等間隔に置く経由地の数。走りたい所は通ることを約束しない目安なので、元の形から外れないようにする。 */
const GUIDE_COUNT = 4;

/**
 * 周回`route`を逆の向きに回る1本を頼む要求。ルートの全体を、逆の向きの走りたい所として送る。`placed`は、送る経由地のうち
 * ルートが元から持つものか（同じ並び）。
 */
export function reverseRequest(
  basis: GenerationInput,
  route: RouteCandidate,
): { request: RouteGenerateRequest; placed: boolean[] } {
  const line = route.geometry.coordinates.map(([longitude, latitude]): Coordinates => ({ longitude, latitude }));
  const kms = routeEdgeKms(route);
  const own = route.waypoint_distances_km;
  const guides = Math.max(0, Math.min(GUIDE_COUNT, routeGenerateConfig.max_waypoints - own.length));
  const gapKm = kms[kms.length - 1] / (guides + 1);
  const points = [
    ...own.map((km) => ({ km, placed: true })),
    ...Array.from({ length: guides }, (_, i) => ({ km: gapKm * (i + 1), placed: false })),
  ].sort((a, b) => b.km - a.km);
  const pointAt = (km: number) => {
    const nearest = kms.reduce((best, at, i) => (Math.abs(at - km) < Math.abs(kms[best] - km) ? i : best), 0);
    return line[route.edge_point_offsets[nearest]];
  };
  return {
    placed: points.map(({ placed }) => placed),
    request: buildGenerateRequest({
      ...basis,
      waypoints: points.map(({ km }) => pointAt(km)),
      rideBands: [{ path: thinnedBandPath([...line].reverse()), widthM: REVERSE_BAND_WIDTH_M }],
      distanceKm: null,
      maxRoutes: 1,
    }),
  };
}
