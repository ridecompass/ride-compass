import type { MapGeoJSONFeature } from "maplibre-gl";

import { sceneHitTargetsOfLayer, type MapScene } from "@/features/map/scene/mapScene";
import {
  ROUTE_HIT_TARGET_CANDIDATE,
  ROUTE_HIT_TARGET_SEGMENT,
  ROUTE_HIT_TARGET_SPLICE_BAND,
} from "@/features/map/scene/groups/routes";
import { POINT_HIT_TARGET, pointLayerOfSceneLayer } from "@/features/map/scene/groups/points";
import { REGULATION_TAP_TARGETS } from "@/features/map/scene/groups/regulationLayers";
import { BAND_HIT_TARGET } from "@/features/map/scene/groups/bands";
import { REGULATION_LAYERS } from "@/lib/mapDisplay/regulationLayers";

/**
 * 地図を押したときの意味（どの意味でも、点・規制を押すとその小窓を開き、長押しすると押した所に近い道を開く）。地点: 何も無い所を
 * 押すと選んでいる地点を置き、ピンを押すとその地点を選ぶ。乗り換え: 乗り換える区間を選ぶ。開く: 選んでいるルートの区間の小窓を開き、
 * 候補の線を押すとそのルートを選ぶ。受けない: ルートの線を押しても何もしない（決まりは `docs/modules/frontend/map-popups.md`
 * 「地図を押したときと地図の小窓」）。
 */
export type MapTapMode = "points" | "splice" | "open" | "none";

/** 板の状態によらず押して開く物。 */
const ALWAYS_OPENABLE = [POINT_HIT_TARGET, ...REGULATION_TAP_TARGETS];

/** 押して受ける物。 */
const OPENABLE_TARGETS: Record<MapTapMode, ReadonlySet<string>> = {
  points: new Set([BAND_HIT_TARGET, ...ALWAYS_OPENABLE]),
  splice: new Set([ROUTE_HIT_TARGET_SPLICE_BAND, ...ALWAYS_OPENABLE]),
  none: new Set(ALWAYS_OPENABLE),
  open: new Set([ROUTE_HIT_TARGET_SEGMENT, ROUTE_HIT_TARGET_CANDIDATE, ...ALWAYS_OPENABLE]),
};

/**
 * 意味ごとに押して開ける対象で、押した所に重なった地物のうち一番上に描かれたもの（乗り換えの帯は区間の上に描くので、
 * 重なった所は帯を選ぶ）。開けない対象は、上に重なっていても飛ばす。
 */
export function openableFeatureAmong(scene: MapScene, tapMode: MapTapMode, features: readonly MapGeoJSONFeature[]) {
  const openable = OPENABLE_TARGETS[tapMode];
  for (const feature of features) {
    const target = sceneHitTargetsOfLayer(scene, feature.layer.id).find((t) => openable.has(t));
    if (target !== undefined) return { feature, target };
  }
  return null;
}

/** 押された地物のうち、一番上に描かれた押せる規制の層（`REGULATION_TAP_TARGETS`）の地物の、層の id と、規制1件ずつの条件の文
 * （重なりを除き、描かれた順）と、先頭の地物の形（経度, 緯度の並び）。押せる規制の層の地物が無ければ null。 */
export function regulationAmong(scene: MapScene, features: readonly MapGeoJSONFeature[]) {
  const targetOf = (feature: MapGeoJSONFeature) =>
    sceneHitTargetsOfLayer(scene, feature.layer.id).find((target) => REGULATION_TAP_TARGETS.includes(target));
  const layer = REGULATION_LAYERS.find((candidate) => candidate.id === features.map(targetOf).find(Boolean));
  if (layer === undefined || layer.tap === null) return null;
  const textProperty = layer.tap.textProperty;
  const hits = features.filter((feature) => targetOf(feature) === layer.id);
  const texts = hits.map((feature) => feature.properties[textProperty]);
  const geometry = hits[0]?.geometry;
  const shape: [number, number][] =
    geometry?.type === "LineString"
      ? geometry.coordinates.map(([lng, lat]) => [lng, lat])
      : geometry?.type === "MultiLineString"
        ? geometry.coordinates.flat().map(([lng, lat]) => [lng, lat])
        : geometry?.type === "Point"
          ? [[geometry.coordinates[0], geometry.coordinates[1]]]
          : [];
  return {
    layerId: layer.id,
    texts: [...new Set(texts.filter((text): text is string => typeof text === "string"))],
    shape,
  };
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
