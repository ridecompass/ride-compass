import type { MapGeoJSONFeature } from "maplibre-gl";

import { sceneHitTargetsOfLayer, type MapScene } from "@/features/map/scene/mapScene";
import {
  ROUTE_HIT_TARGET_CANDIDATE,
  ROUTE_HIT_TARGET_SEGMENT,
  ROUTE_HIT_TARGET_EDIT_OPTION,
} from "@/features/map/scene/groups/routes";
import { POINT_HIT_TARGET, pointLayerOfSceneLayer } from "@/features/map/scene/groups/points";
import { BAND_HIT_TARGET } from "@/features/map/scene/groups/bands";
import { ROAD_HIT_TARGET } from "@/features/map/scene/groups/drawnRoads";

/**
 * 地図を押したときの意味（帯のほかは、点を押すとその小窓を開き、長押しすると押した所に近い道を開く）。開く: 何も無い所・
 * ピンを押すとその地点の小窓を、選んでいるルートの区間を押すと区間の小窓を開き、候補の線を押すとそのルートを、帯か必ず通る道を押すと
 * それを選ぶ。編集: ルート編集のルートの線を受ける。受けない: ルートの線を押しても何もしない。帯: 道指定の間で、帯か必ず通る道を押すと
 * それを選び、ほかの所を押すと選びを外して小窓を閉じる（点・長押しは受けない）。決まりは `docs/modules/frontend/map-popups.md`「地図を押したときと地図の小窓」。
 */
export type MapTapMode = "open" | "edit" | "none" | "band";

/** 板の状態によらず押して開く物（描く間を除く）。 */
const ALWAYS_OPENABLE = [POINT_HIT_TARGET];

/** 押して受ける物。 */
const OPENABLE_TARGETS: Record<MapTapMode, ReadonlySet<string>> = {
  open: new Set([
    BAND_HIT_TARGET,
    ROAD_HIT_TARGET,
    ROUTE_HIT_TARGET_SEGMENT,
    ROUTE_HIT_TARGET_CANDIDATE,
    ...ALWAYS_OPENABLE,
  ]),
  edit: new Set([ROUTE_HIT_TARGET_EDIT_OPTION, ...ALWAYS_OPENABLE]),
  none: new Set(ALWAYS_OPENABLE),
  band: new Set([BAND_HIT_TARGET, ROAD_HIT_TARGET]),
};

/**
 * 意味ごとに押して開ける対象で、押した所に重なった地物のうち一番上に描かれたもの。開けない対象は、上に重なっていても飛ばす。
 */
export function openableFeatureAmong(scene: MapScene, tapMode: MapTapMode, features: readonly MapGeoJSONFeature[]) {
  const openable = OPENABLE_TARGETS[tapMode];
  for (const feature of features) {
    const target = sceneHitTargetsOfLayer(scene, feature.layer.id).find((t) => openable.has(t));
    if (target !== undefined) return { feature, target };
  }
  return null;
}

/** 押された地物のうち点の層の地物を、点の宣言と点の位置と並べる（押した所に描かれている点の全部）。 */
export function pointsAmong(features: readonly MapGeoJSONFeature[]) {
  return features.flatMap((feature) => {
    const layer = pointLayerOfSceneLayer(feature.layer.id);
    if (layer === undefined || feature.geometry.type !== "Point") return [];
    const [lng, lat] = feature.geometry.coordinates;
    return [{ layer, feature, at: [lng, lat] as [number, number] }];
  });
}
