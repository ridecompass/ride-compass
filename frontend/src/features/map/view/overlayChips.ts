/** 地図上チップ（`MapOverlayControls`）へ渡す1枚ずつの状態と、レイヤーのON/OFFの保存形式。
 *
 * チップも▾の中の中身も宣言から作る——チップはレイヤーカタログ（`buildMapLayers`）、絞り込める
 * 凡例は`scene/legends.ts`、表示専用の凡例は記述子の`readOnlyLegend`。
 */
import { translate } from "@/i18n/config";
import {
  isLensLayer,
  TILE_ZOOM_TOO_WIDE_NOTICE,
  type LayerDataStatusByLayer,
  type ChipLayerDescriptor,
  type MapLayerDescriptor,
  type MapLayerId,
  type MapLayerVisibility,
} from "@/features/map/layers/mapLayers";
import type { RoadMapLayerView } from "@/types/route";
import type { LegendFilterSummaryAxis } from "@/features/map/MapOverlayControls/LegendDetails";
import type { LegendEntry } from "@/lib/mapDisplay/legendFilter";
import type { OverlayLayerChip } from "@/features/map/MapOverlayControls/OverlayLayerRow";
import {
  disasterSourceLegendAxis,
  pointLegendAxes,
  regulationLegendAxes,
  footpathLegendAxes,
  roadLegendAxes,
  type SceneLegendAxis,
} from "@/features/map/scene/legends";
import type { MapTheme } from "@/lib/mapTheme";
import type { ClassAvoidance, LevelPaint } from "@/lib/roadAvoidance";

import { hiddenKeysOf, presentHiddenKeys } from "./legendFilters";
import type { HiddenLegendKeys } from "./mapLook";

type ChipLegend = Omit<LegendFilterSummaryAxis, "hiddenKeys">;

// 点・災害・道に規制を描く層の凡例は生成物の宣言と地の明るさ（規制の見本は地図と同じ色で描く）だけから決まるので、地の明るさごとに
// 一度だけ組む。
const DECLARED_LEGEND_AXES_ON: Readonly<Record<MapTheme, readonly SceneLegendAxis[]>> = {
  light: [...pointLegendAxes(), disasterSourceLegendAxis(), ...regulationLegendAxes("light")],
  dark: [...pointLegendAxes(), disasterSourceLegendAxis(), ...regulationLegendAxes("dark")],
};

function chipLegends(layer: ChipLayerDescriptor, legendAxes: readonly SceneLegendAxis[]): ChipLegend[] {
  return [
    ...legendAxes
      .filter((axis) => axis.layerId === layer.id)
      .map((axis) => ({
        label: axis.label,
        legend: axis.entries,
        axisId: axis.axisId,
      })),
    ...(layer.readOnlyLegend ?? []),
  ];
}

/** 地図上チップの一覧。レンズの層は出さない——出し入れは色分け（`LensControl`）が持つ。チップの束ね方
 * （`mapLayers.ts: mapOverlayGroupFor`）は中分類しか見ないので、除くのはここの1か所で、束ねる前に除く。 */
export function overlayChips(options: {
  layers: readonly MapLayerDescriptor[];
  roadLayers: readonly RoadMapLayerView[];
  visibility: MapLayerVisibility;
  hidden: HiddenLegendKeys;
  dataStatus: LayerDataStatusByLayer;
  /** レイヤーごとの、描いている値の扱いの但し書き。 */
  caveats: Partial<Record<MapLayerId, string>>;
  zoomTooWideLayerIds: readonly MapLayerId[];
  /** 地図の地の明るさ。凡例の見本を地図と同じ色にする。 */
  mapTheme: MapTheme;
  /** 道路の色を避け方ごとにしている間だけ渡す、道の線の層の区分ごとの避け方、層の凡例へ添える層に無い行（いつも通れない道）と、
   * 歩行者用の道の扱いの段。道の凡例を避け方の色と名前にする。 */
  avoidance?: {
    readonly classesOf: (layerId: string) => ClassAvoidance;
    readonly unlayeredOf: (layerId: string) => readonly LegendEntry[];
    readonly footpath: LevelPaint | null;
  };
}): OverlayLayerChip[] {
  const { hidden, avoidance } = options;
  const legendAxes = [
    ...roadLegendAxes(options.roadLayers, avoidance),
    ...footpathLegendAxes(options.mapTheme, avoidance?.footpath ?? null),
    ...DECLARED_LEGEND_AXES_ON[options.mapTheme],
  ];
  // 避け方の色で塗っている道の層の説明。
  const descriptionOf = (layer: ChipLayerDescriptor) =>
    avoidance !== undefined && avoidance.classesOf(layer.id).size > 0
      ? translate("map.overlay.avoidanceDescription")
      : layer.description;
  return options.layers
    .filter((layer): layer is ChipLayerDescriptor => !isLensLayer(layer))
    .map((layer) => ({
      id: layer.id,
      label: layer.label,
      icon: layer.icon,
      on: options.visibility[layer.id] === true,
      title: layer.description,
      notice: options.zoomTooWideLayerIds.includes(layer.id) ? TILE_ZOOM_TOO_WIDE_NOTICE : null,
      legendDetails: chipLegends(layer, legendAxes).map((axis): LegendFilterSummaryAxis => ({
        ...axis,
        hiddenKeys: axis.axisId === undefined ? [] : presentHiddenKeys(axis.legend, hiddenKeysOf(hidden, axis.axisId)),
      })),
      category: layer.category,
      panelHint: layer.panelHint
        ? translate("map.overlay.panelHintWithDetail", { description: descriptionOf(layer), detail: layer.panelHint })
        : translate("map.overlay.panelHint", { description: descriptionOf(layer) }),
      dataStatus: options.dataStatus[layer.id],
      caveat: options.caveats[layer.id],
    }));
}
