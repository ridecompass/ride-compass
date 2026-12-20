"use client";

import { useMemo } from "react";

import type { MapCatalog } from "@/features/map/mapCatalog";
import { sceneInputsFrom } from "@/features/map/scene/sceneInputs";
import { buildMapScene, type SceneInputs } from "@/features/map/scene/buildScene";
import { interactiveSceneLayerIds } from "@/features/map/scene/mapScene";

type MapSceneSources = Omit<Parameters<typeof sceneInputsFrom>[0], "catalog"> & {
  readonly catalog: MapCatalog;
};

/** 地図に載るもの全部の入力から scene を組む。**ここが scene の唯一の組み立て口**。 */
export function useMapScene({
  look,
  basemapRoadWidth,
  catalog,
  routes,
  selectedRouteId,
  spliceStretches,
  splicedRoute,
  splicedSegments,
  spliceEndsOnPin,
  inspectedShape,
  travelledKm,
  selectedRouteSegment,
  routePath,
  bands,
  selectedBand,
  regulationCited,
}: MapSceneSources) {
  const sceneInputs = useMemo<SceneInputs>(
    () =>
      sceneInputsFrom({
        look,
        basemapRoadWidth,
        catalog,
        routes,
        selectedRouteId,
        spliceStretches,
        splicedRoute,
        splicedSegments,
        spliceEndsOnPin,
        inspectedShape,
        travelledKm,
        selectedRouteSegment,
        routePath,
        bands,
        selectedBand,
        regulationCited,
      }),
    [
      look,
      basemapRoadWidth,
      catalog,
      routes,
      selectedRouteId,
      spliceStretches,
      splicedRoute,
      splicedSegments,
      spliceEndsOnPin,
      inspectedShape,
      travelledKm,
      selectedRouteSegment,
      routePath,
      bands,
      selectedBand,
      regulationCited,
    ],
  );
  const scene = useMemo(() => buildMapScene(sceneInputs), [sceneInputs]);
  // 押せるのは scene が当たり判定を宣言したレイヤーだけ。
  const interactiveLayerIds = useMemo(() => interactiveSceneLayerIds(scene), [scene]);
  return { scene, interactiveLayerIds };
}
