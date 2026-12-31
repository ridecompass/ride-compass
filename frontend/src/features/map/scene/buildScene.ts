/** 地図に載るもの全部を、1つの scene へ組み立てる。
 *
 * ここが**唯一の組み立て口**。家族ごとに別の経路で地図を触らせないことで、重なり順・
 * 表示・絞り込みが1箇所で決まる（家族を1つ足すのは、`buildMapScene`の並びへ1行足すこと）。
 *
 * 受け取るのは**実行時にしか決まらない値だけ**——タイルの配信先・取得した中身・
 * 表示ON/OFF・凡例で隠した行・実行時に増える軸。
 */
import type { MapScene } from "./mapScene";
import { composeScene } from "./mapSceneGroups";
import { areaRasterGroup, type AreaRasterState } from "@/features/map/scene/groups/areaRasters";
import { footpathGroup, type FootpathState } from "@/features/map/scene/groups/footpaths";
import { bandGroup, type BandState } from "@/features/map/scene/groups/bands";
import { drawnRoadGroup, type DrawnRoadState } from "@/features/map/scene/groups/drawnRoads";
import { axisLineGroup, type AxisLineState } from "@/features/map/scene/groups/axisLines";
import { rideTrackGroup, type RideTrackLines } from "@/features/map/scene/groups/rideTrack";
import { inspectedGroup, type InspectedState } from "@/features/map/scene/groups/inspected";
import { pointGroup, type PointState } from "@/features/map/scene/groups/points";
import { regulationGroup, type RegulationState } from "@/features/map/scene/groups/regulationLayers";
import { roadLineGroup, type RoadLineState } from "@/features/map/scene/groups/roadLines";
import { routeGroup, type RouteState } from "@/features/map/scene/groups/routes";
import { weatherGroup, type WeatherState } from "@/features/map/scene/groups/weather";

export type SceneInputs = {
  readonly area: AreaRasterState;
  readonly road: RoadLineState;
  readonly inspected: InspectedState;
  readonly regulation: RegulationState;
  readonly footpath: FootpathState;
  readonly axis: AxisLineState;
  readonly point: PointState;
  readonly weather: WeatherState;
  readonly route: RouteState;
  readonly band: BandState;
  readonly drawnRoad: DrawnRoadState;
};

export function buildMapScene(inputs: SceneInputs): MapScene {
  return composeScene([
    areaRasterGroup(inputs.area),
    roadLineGroup(inputs.road),
    inspectedGroup(inputs.inspected),
    footpathGroup(inputs.footpath),
    regulationGroup(inputs.regulation),
    axisLineGroup(inputs.axis),
    weatherGroup(inputs.weather),
    // 走りたい所の帯は太く薄いので、ルートの線を覆わないよう下に描く。必ず通る道は帯の上に描く。
    bandGroup(inputs.band),
    drawnRoadGroup(inputs.drawnRoad),
    routeGroup(inputs.route),
    pointGroup(inputs.point),
  ]);
}

/** 全体図（`MapOverview/MapOverview.tsx`）に載せる、気象の家族だけの scene。 */
export function buildOverviewScene(weather: WeatherState): MapScene {
  return composeScene([weatherGroup(weather)]);
}

/** 走行ログの地図（`RideTrackMap/RideTrackMap.tsx`）に載せる、走った線だけの scene。 */
export function buildRideTrackScene(lines: RideTrackLines): MapScene {
  return composeScene([rideTrackGroup(lines)]);
}
