// 段で塗る災害の範囲の印の地物。地図が描いているコマのタイルの画素の段（`layers/jmaTileMasks.ts`）を、見えている範囲の格子点で読む
// （`layers/hazardRanges.ts`）。地図を動かす・タイルが届くたびに求め直す。印が1つも無い間は、範囲が変わっても
// 同じ参照を返す（返す値の参照が変わることを、印が変わった知らせとして使えるように）。

import { useMemo, useSyncExternalStore } from "react";

import { isTilePayload, type DynamicWeatherGroupState } from "@/features/map/layers/dynamicWeather";
import { hazardMarkPoints, jmaTileZoomAt } from "@/features/map/layers/hazardRanges";
import { jmaTileMasksOf, jmaTileMasksVersion, subscribeJmaTileMasks } from "@/features/map/layers/jmaTileMasks";
import { HAZARD_ELEMENTS, hazardMarkImageId, hazardMarkSizePx } from "@/features/map/scene/groups/weatherDrawings";
import type { MapViewport } from "@/features/map/view/mapLook";
import { mapDisplay } from "@/types/generated/mapDisplay";
import weatherScales from "@/types/generated/weather-scales.json";

const EMPTY: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

export function useHazardRanges(
  disaster: DynamicWeatherGroupState | undefined,
  viewport: MapViewport | null,
): GeoJSON.FeatureCollection {
  const masksVersion = useSyncExternalStore(subscribeJmaTileMasks, jmaTileMasksVersion, jmaTileMasksVersion);
  return useMemo(() => {
    void masksVersion;
    if (disaster === undefined || viewport === null) return EMPTY;
    // 災害ごとに格子を印1つ分ずつ横へずらし、同じ所に重なった災害の印を横に並べる。
    // 格子の間は、ずらした分の合計より広く取り、寄ったときも隣の格子の印と重ねない。
    const shift = hazardMarkSizePx(viewport.zoom);
    const spacing = Math.max(mapDisplay.weather.hazardMarkSpacingPx, (HAZARD_ELEMENTS.length + 1) * shift);
    const features: GeoJSON.Feature[] = HAZARD_ELEMENTS.flatMap((element, index) => {
      const state = disaster[element.source];
      if (!state?.visible || state.payload === undefined || !isTilePayload(state.payload)) return [];
      const tiles = jmaTileMasksOf(state.payload.tileUrlTemplate);
      if (tiles === undefined) return [];
      const z = jmaTileZoomAt(viewport.zoom, element.tile);
      const levels = weatherScales[element.levelScale];
      return hazardMarkPoints(tiles, z, viewport, viewport.zoom, spacing, index * shift).map(
        ({ at, level }): GeoJSON.Feature => ({
          type: "Feature",
          properties: { image: hazardMarkImageId(element.source, levels[level - 1].key) },
          geometry: { type: "Point", coordinates: [at[0], at[1]] },
        }),
      );
    });
    return features.length === 0 ? EMPTY : { type: "FeatureCollection", features };
  }, [disaster, viewport, masksVersion]);
}
