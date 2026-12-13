/** 歩行者用の道の層（生成物の`mapDisplay.footpath`）。道路網に入れていない、歩いて通る道を、タイルに焼いた道の種類ごとの線の形
 * （太さ・破線・薄さ）で描き、自転車で走る道の線と見分けられるようにする。色は種類によらず1色で、地の明るさで選ぶ（道路の色を避け方ごとにしている間は、この道の扱いの段の色）。 */
import type { FilterSpecification } from "maplibre-gl";

import { mapDisplay } from "@/types/generated/mapDisplay";

import { semanticColorsOn, type MapTheme } from "@/lib/mapTheme";
import type { LevelPaint } from "@/lib/roadAvoidance";

import { declareGroup, type SceneLayerEntry } from "@/features/map/scene/mapSceneGroups";
import { roadTileSource, roadTileSourceId, type RoadTiles } from "@/features/map/scene/groups/roadLines";

export const FOOTPATH = mapDisplay.footpath;

type FootpathKind = keyof typeof FOOTPATH.kinds;
type FootpathKindSpec = (typeof FOOTPATH.kinds)[FootpathKind];

/** 道の種類（並びは凡例の並び）。 */
export const FOOTPATH_KINDS = Object.entries(FOOTPATH.kinds) as [FootpathKind, FootpathKindSpec][];

/** 地の明るさ`theme`での線の色。道路の色を避け方ごとにしている間は、この道の扱いの段（`avoidanceLevel`）の色（`avoidance`）。 */
export function footpathColor(theme: MapTheme, avoidance: LevelPaint | null): string {
  return avoidance?.color ?? semanticColorsOn(theme)[FOOTPATH.color];
}

export type FootpathState = {
  /** 歩行者用の道のタイルの配信先。 */
  readonly tiles: RoadTiles;
  /** 層の id ごとの表示ON/OFF。 */
  readonly visible: Readonly<Record<string, boolean>>;
  /** 層の id ごとの、凡例で隠した行の鍵。 */
  readonly hiddenKeys: Readonly<Record<string, readonly string[]>>;
  readonly theme: MapTheme;
  /** 道路の色を避け方ごとにしている間の、この道の扱いの段。していなければ null。 */
  readonly avoidance: LevelPaint | null;
};

export const footpathGroup = declareGroup<FootpathState>((state) => {
  const shown = state.visible[FOOTPATH.layerId] === true;
  const hiddenKeys = state.hiddenKeys[FOOTPATH.layerId] ?? [];
  const color = footpathColor(state.theme, state.avoidance);
  const layers: SceneLayerEntry[] = FOOTPATH_KINDS.map(([kind, spec]) => ({
    role: `${FOOTPATH.layerId}-${kind}`,
    tier: "observedLine",
    source: roadTileSourceId(FOOTPATH.roadLayer),
    sourceLayer: state.tiles.sourceLayer,
    type: "line",
    paint: {
      "line-color": color,
      "line-width": spec.widthPx,
      "line-opacity": spec.opacity,
      ...(spec.dash === null ? {} : { "line-dasharray": [...spec.dash] }),
    },
    filter: ["==", ["get", FOOTPATH.kindProperty], kind] as FilterSpecification,
    visible: shown && !hiddenKeys.includes(kind),
  }));
  return { sources: [roadTileSource(FOOTPATH.roadLayer, state.tiles)], layers };
});
