import type { components } from "@/types/generated/api";
import { viewportCenter, type MapViewport } from "@/features/map/view/mapLook";
import { normalizeDeg, turnBetween } from "@/lib/cardinalLabel";
import { nearestEdge } from "@/lib/localPlane";
import { groundMetersPerPixel } from "@/lib/mapScale";
import type { StreetViewAim } from "@/lib/streetViewUrl";

/** 画面の中央からルートの線までがこれ（画面の px）より近ければ、矢印をルートの進む向きへ向ける。px で決めるのは、利用者が
 * 「中央の近くにルートがある」と見るのが地図の縮尺によらず画面の上の隔たりだから。 */
const ROUTE_NEAR_PX = 48;

/** 道の向きからこれ（度）より大きく回した向きは、道の脇の物を見る向きとして道へ寄せない。 */
const ROAD_TURN_MAX_DEG = 45;

/** 地図に出している矢印。`road`は点を寄せた道の線（地図に太く出す）で、寄せていなければnull。 */
export interface PlacedAim extends StreetViewAim {
  road: readonly (readonly [number, number])[] | null;
}

/**
 * 矢印を出し始める地点と向き。地点は見えている所の真ん中。向きは、ルートの線が真ん中の近くを通ればその辺の進む向き、
 * 通らなければ画面の上（地図の向き）。
 */
export function initialAim(viewport: MapViewport, routePath: readonly (readonly [number, number])[] | null): PlacedAim {
  const { latitude, longitude } = viewportCenter(viewport);
  const lngLat = [longitude, latitude] as const;
  const edge = routePath === null ? null : nearestEdge(routePath, lngLat);
  const nearM = ROUTE_NEAR_PX * groundMetersPerPixel(latitude, viewport.zoom);
  return { lngLat, headingDeg: edge !== null && edge.offsetM <= nearM ? edge.bearing : viewport.bearing, road: null };
}

/**
 * 矢印`aim`を、近い順の道`roads`へ寄せる。道の辿れる向きのうち矢印の向きから`ROAD_TURN_MAX_DEG`以内のものを持つ一番近い道の線の
 * 上へ点を、その向きへ向きを寄せる（上下線が分かれた道では、矢印の向きに走る側の線を選ぶ）。そういう道が無ければ、一番近い道の線の
 * 上へ点だけを寄せ、向きは保つ。道が無ければnull。
 */
export function snapAim(
  aim: StreetViewAim,
  roads: readonly Pick<components["schemas"]["RoadAt"], "shape" | "travel_along" | "travel_against">[],
): PlacedAim | null {
  const onRoads = roads.flatMap((road) => {
    const edge = nearestEdge(road.shape, aim.lngLat);
    return edge === null
      ? []
      : [
          {
            road: road.shape,
            edge,
            headings: [
              ...(road.travel_along ? [edge.bearing] : []),
              ...(road.travel_against ? [normalizeDeg(edge.bearing + 180)] : []),
            ],
          },
        ];
  });
  for (const { road, edge, headings } of onRoads) {
    const headingDeg = headings.find((heading) => turnBetween(heading, aim.headingDeg) <= ROAD_TURN_MAX_DEG);
    if (headingDeg !== undefined) return { lngLat: edge.point, headingDeg, road };
  }
  const nearest = onRoads[0];
  return nearest === undefined ? null : { lngLat: nearest.edge.point, headingDeg: aim.headingDeg, road: nearest.road };
}
