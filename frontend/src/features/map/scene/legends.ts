/** 地図チップの凡例の行（道の属性・点・災害）を、地図を描いているのと同じ宣言から作る。
 *
 * 分類と色は、道は`lib/mapDisplay/roadTracks.ts: roadTrackRows`、点はグループ（`groups/*.ts`）の宣言、災害は源泉の気象の段、値が無い行は
 * `NO_DATA_LEGEND_BAND`から引く——凡例が別に色を持つと、地図とチップの色が静かに食い違う。
 */
import { translate } from "@/i18n/config";
import { dashedSwatch, type LegendEntry } from "@/lib/mapDisplay/legendFilter";
import { NO_DATA_LEGEND_BAND } from "@/lib/mapDisplay/mapColorLegend";
import { ROAD_OTHER_KEY, roadTrackRows } from "@/lib/mapDisplay/roadTracks";
import type { ClassAvoidance, LevelPaint } from "@/lib/roadAvoidance";
import type { RoadMapLayerView } from "@/types/route";

import { mapDisplay } from "@/types/generated/mapDisplay";
import palette from "@/types/generated/palette.json";
import weatherScales from "@/types/generated/weather-scales.json";

import { FOOTPATH, FOOTPATH_KINDS, footpathColor } from "@/features/map/scene/groups/footpaths";
import { pointAxisKey } from "@/features/map/scene/groups/points";
import { regulationPatterns } from "@/features/map/layers/regulationPatterns";
import { REGULATION_LAYERS, REGULATION_REST_KEY, type RegulationMark } from "@/lib/mapDisplay/regulationLayers";
import type { MapTheme } from "@/lib/mapTheme";
import { hazardLegendSwatch } from "@/features/map/scene/groups/weatherDrawings";
import { POINT_LAYERS, pointIconScales, type PointAxis } from "@/lib/mapDisplay/pointLayers";
import { DISASTER_ELEMENTS, DISASTER_LAYER_ID, type DisasterElement } from "@/features/map/layers/dynamicWeather";

/** 凡例1本ぶん。1つのチップが複数の軸を持つことがある。 */
export type SceneLegendAxis = {
  /** 地図チップのid（＝レイヤーの役割）。 */
  readonly layerId: string;
  /** 隠した行を覚えておく鍵。 */
  readonly axisId: string;
  /** 軸が1本だけなら見出しは空でよい（チップ名で足りる）。 */
  readonly label: string;
  readonly entries: readonly LegendEntry[];
};

/** 道の線の層ごとの凡例。鍵は層の鍵（チップのidと、隠した行を覚えておく鍵を兼ねる）。`avoidance`を渡すと（道路の色を避け方ごと
 * にしている間）、避け方の行のある区分だけを、見本を今の避け方の色にし行の右に避け方の名前を添えて並べ（地図もその区分だけを塗る）、
 * 先頭に層の凡例へ添える層に無い行（`unlayeredOf`。いつも通れない道）を並べる。 */
export function roadLegendAxes(
  layers: readonly RoadMapLayerView[],
  avoidance?: {
    readonly classesOf: (layerId: string) => ClassAvoidance;
    readonly unlayeredOf: (layerId: string) => readonly LegendEntry[];
  },
): readonly SceneLegendAxis[] {
  return layers.map((layer) => {
    const rows = roadTrackRows(layer).map((row) => ({ ...row, line: true as const }));
    const classes = avoidance?.classesOf(layer.id);
    return {
      layerId: layer.id,
      axisId: layer.id,
      // 見出しはチップ名で足りる（軸が1本しかない）。
      label: "",
      entries:
        avoidance === undefined || classes === undefined
          ? rows
          : [
              ...avoidance.unlayeredOf(layer.id),
              ...rows.flatMap((row) => {
                const level = classes.get(row.key);
                return level === undefined ? [] : [{ ...row, color: level.color, note: level.name }];
              }),
            ],
    };
  });
}

/** 道に規制を描く層ごとの凡例。どの種類にも当たらない縞の行（宣言にあれば先頭）と、規制の種類ごとの行（並びと名前は種類の
 * 宣言のまま）で、見本は地図と同じ色と形（標識・丸は地図と同じ大きさ）、説明は種類を描く絵ごと。 */
export function regulationLegendAxes(theme: MapTheme): SceneLegendAxis[] {
  return REGULATION_LAYERS.map((layer) => {
    const { swatches } = regulationPatterns(layer, theme);
    const entryOf = (mark: RegulationMark): Omit<LegendEntry, "key" | "label"> => {
      const swatch = swatches[mark];
      if (swatch === undefined) throw new Error(`層${layer.id}は絵${mark}の描き方を宣言していない`);
      return { description: layer.markDescriptions[mark], ...swatch };
    };
    return {
      layerId: layer.id,
      axisId: layer.id,
      label: "",
      entries: [
        ...(layer.rest === null ? [] : [{ key: REGULATION_REST_KEY, ...entryOf("stripe"), ...layer.rest }]),
        ...Object.entries(layer.kinds).map(([key, { label, mark }]) => ({ key, label, ...entryOf(mark) })),
      ],
    };
  });
}

/** 歩行者用の道の凡例。行は道の種類で、見本は地図と同じ色の線に、地図と同じ割合の破線を描く。道路の色を避け方ごとにしている間
 * （`avoidance`はこの道の扱いの段）は、見本をその段の色にし、行の右に段の名前を出す。 */
export function footpathLegendAxes(theme: MapTheme, avoidance: LevelPaint | null): SceneLegendAxis[] {
  const color = footpathColor(theme, avoidance);
  return [
    {
      layerId: FOOTPATH.layerId,
      axisId: FOOTPATH.layerId,
      label: "",
      entries: FOOTPATH_KINDS.map(([key, spec]) => ({
        key,
        label: spec.label,
        description: spec.description,
        color,
        line: true as const,
        ...(avoidance === null ? {} : { note: avoidance.name }),
        ...(spec.dash === null ? {} : { pattern: dashedSwatch(color, spec.dash, spec.widthPx) }),
      })),
    },
  ];
}

/** 最初に凡例で隠しておく行。区分の外の道を隠す層（`hide_missing_rows`）の、値の無い道の行（データなしを分ける層では
 * データなし、分けない層では該当なし）と、源泉が最初は隠すとした天気の要素の行（チップidの軸の、名前付きソースの行）。 */
export function initiallyHiddenLegendKeys(
  layers: readonly RoadMapLayerView[],
): Readonly<Record<string, readonly string[]>> {
  const weatherSources = new Map<string, Set<string>>();
  for (const element of mapDisplay.weatherElements) {
    if (!element.initiallyHidden) continue;
    weatherSources.set(element.group, (weatherSources.get(element.group) ?? new Set()).add(element.source));
  }
  return Object.fromEntries([
    ...layers
      .filter((layer) => layer.hide_missing_rows)
      .map((layer) => [layer.id, [layer.has_no_data ? NO_DATA_LEGEND_BAND.key : ROAD_OTHER_KEY]]),
    ...[...weatherSources].map(([group, sources]) => [group, [...sources]]),
  ]);
}

/** 点の凡例。**色見本を出すのは、地図の色式が読む先頭の軸だけ**で、見本は地図と同じ絵にする。2本目以降の軸は
 * 地図では大きさだけで表れるので、見本は先頭の軸の最初の行の絵の外形を、色を持たない灰で、地図の絵と同じ大きさにする。 */
function pointAxisLegend(layer: (typeof POINT_LAYERS)[number], axis: PointAxis, index: number): SceneLegendAxis {
  const scales = pointIconScales(axis);
  const shape = layer.display_axes[0].categories[0];
  return {
    layerId: layer.attr_id,
    axisId: pointAxisKey(layer, axis),
    label: axis.label,
    entries: axis.categories.map((category, i) => ({
      key: category.key,
      label: category.label,
      description: category.description,
      ...(index === 0 && "color" in category
        ? { color: category.color, ...("glyph" in category ? { glyph: category.glyph } : {}) }
        : {
            color: palette.semantic.legend_size_only,
            diameterPx: mapDisplay.point.iconSizePx * scales[i],
            ...("glyph" in shape ? { glyph: shape.glyph } : {}),
          }),
    })),
  };
}

export function pointLegendAxes(): readonly SceneLegendAxis[] {
  return POINT_LAYERS.flatMap((layer) =>
    layer.display_axes.map((axis: PointAxis, index: number) => pointAxisLegend(layer, axis, index)),
  );
}

/** 段の並びから鍵で1段の色を引く。位置で引くと、源泉が段を足した・並べ替えたときに別の段を指す。 */
function levelColor(levels: readonly { key: string; color: string }[], key: string): string {
  const level = levels.find((candidate) => candidate.key === key);
  if (!level) throw new Error(`気象の段に鍵が無い: ${key}`);
  return level.color;
}

/** 段で塗る災害の要素の色見本にする段。注意を促す段の色（平常時の色を見本にすると、どの要素も同じに見える）。 */
const SWATCH_LEVEL_KEY: Record<NonNullable<DisasterElement["levelScale"]>, string> = {
  risk_levels: "level2",
  thunder_activity: "level2",
  tornado_potential: "potential1",
};

/** 段で塗らない災害の要素の見本（地図と同じ印）。鍵は源泉が段を宣言していないソースで、要素が増えれば型検査が落ちる。 */
const UNSCALED_SOURCE_SWATCH: Record<
  Extract<DisasterElement, { levelScale: null }>["source"],
  Pick<LegendEntry, "color" | "mark">
> = {
  liden: { color: palette.semantic.mark_ink, mark: "liden" },
};

function disasterSwatch(element: DisasterElement): Pick<LegendEntry, "color" | "mark" | "badge"> {
  if (element.levelScale === null) return UNSCALED_SOURCE_SWATCH[element.source];
  return (
    hazardLegendSwatch(element.source) ?? {
      color: levelColor(weatherScales[element.levelScale], SWATCH_LEVEL_KEY[element.levelScale]),
    }
  );
}

/** 災害チップの要素ごとの表示切替。隠した要素は取りに行かない（地図の絞り込みではなく取得を止める）。
 * 行の並びと名前は源泉の要素の宣言のまま。 */
export function disasterSourceLegendAxis(): SceneLegendAxis {
  return {
    layerId: DISASTER_LAYER_ID,
    axisId: DISASTER_LAYER_ID,
    label: translate("map.legend.disasterSources"),
    entries: [...new Map(DISASTER_ELEMENTS.map((element) => [element.source, element]))].map(([source, element]) => ({
      key: source,
      label: element.label,
      description: element.description ?? undefined,
      ...disasterSwatch(element),
    })),
  };
}
