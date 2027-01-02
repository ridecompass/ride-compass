// 道のりのグラフ（`features/route/RouteProfile/RouteProfile.tsx`）を描く足場。費用の軸の一覧と候補の負荷の内訳、東へ1kmずつ進む区間と、
// 既定の受け口を渡した図を組む。`RouteProfile.test.tsx`が使う。
import type { ComponentProps } from "react";

import RouteProfile from "@/features/route/RouteProfile/RouteProfile";
import { costAxisCatalogFromResponse } from "@/hooks/useCostAxisCatalog";
import { costAxisCatalog, costAxisEntry } from "@/testing/costAxes";
import { makeRouteCandidate, makeRouteSegment, penaltyFields } from "@/testing/routeFixtures";
import type { PenaltyBreakdown, RouteCandidate } from "@/types/route";

/** 費用の軸（登坂・振動・向かい風）。段の境目は1kmあたり10秒と30秒。 */
export const PROFILE_COST_CATALOG = costAxisCatalogFromResponse(
  costAxisCatalog(
    costAxisEntry("ascent", { label: "登坂", lens: { thresholds: [10, 30] } }),
    costAxisEntry("vibration", { label: "振動", lens: { thresholds: [10, 30] } }),
    costAxisEntry("headwind", { label: "向かい風", lens: { thresholds: [10, 30] } }),
  ),
);

/** 候補全体の代償の内訳。登坂と振動は1分以上、向かい風は1分未満。 */
export const PROFILE_PENALTY: PenaltyBreakdown = {
  axis_seconds: { ascent: 120, vibration: 90, headwind: 20 },
  preferred_seconds: 0,
  avoided_seconds: 0,
  total_seconds: 230,
  burden_seconds: 230,
};

/** 北緯35度の上を東へ、`index`km目から1km進む区間。`elevations`があれば始めと終わりの標高を持つ。 */
export function eastSegment(index: number, axisSeconds: Record<string, number>, elevations?: [number, number]) {
  const start = 139 + index * 0.01;
  const end = start + 0.01;
  return makeRouteSegment({
    distance_km: 1,
    ...penaltyFields(axisSeconds, 1),
    start_latitude: 35,
    start_longitude: start,
    end_latitude: 35,
    end_longitude: end,
    ...(elevations && {
      geometry: {
        type: "LineString",
        coordinates: [
          [start, 35, elevations[0]],
          [end, 35, elevations[1]],
        ],
      },
      point_distances_m: [index * 1000, (index + 1) * 1000],
    }),
  });
}

// 東へ1kmずつ進む2区間。前は登坂と振動が効き、標高を持つ。後ろは負荷の内訳も標高も無い。
const CLIMB = eastSegment(0, { ascent: 40, vibration: 40 }, [12, 31.6]);
const UNKNOWN = makeRouteSegment({
  distance_km: 1,
  start_latitude: 35,
  start_longitude: 139.01,
  end_latitude: 35,
  end_longitude: 139.02,
});

type Props = ComponentProps<typeof RouteProfile>;

/** `CLIMB`・`UNKNOWN`を通るルートの図（ルートの欄は`route`で、ほかは`props`で上書きする）。 */
export function profileElement({
  route,
  ...props
}: Partial<Omit<Props, "route">> & { route?: Partial<RouteCandidate> } = {}) {
  return (
    <RouteProfile
      route={makeRouteCandidate({ segments: [CLIMB, UNKNOWN], penalty: PROFILE_PENALTY, ...route })}
      catalog={PROFILE_COST_CATALOG}
      selected={null}
      arrivalClock={null}
      {...props}
    />
  );
}
