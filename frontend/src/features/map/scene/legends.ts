/** 地図チップの凡例の行（道の属性・点・災害）を、地図を描いているのと同じ宣言から作る。
 *
 * 分類と色は、道は`lib/mapDisplay/roadTracks.ts: roadTrackRows`、点はグループ（`groups/*.ts`）の宣言、災害は源泉の気象の段、値が無い行は
 * `NO_DATA_LEGEND_BAND`から引く——凡例が別に色を持つと、地図とチップの色が静かに食い違う。
 */
import type { LegendEntry } from "@/lib/mapDisplay/legendFilter";
import { NO_DATA_LEGEND_BAND } from "@/lib/mapDisplay/mapColorLegend";
import { ROAD_OTHER_KEY, roadTrackRows } from "@/lib/mapDisplay/roadTracks";
import type { RoadMapLayerView } from "@/types/route";

import { mapDisplay } from "@/types/generated/mapDisplay";
import palette from "@/types/generated/palette.json";
import weatherScales from "@/types/generated/weather-scales.json";

import { pointAxisKey } from "@/features/map/scene/groups/points";
import {
  LEGAL_ALWAYS_STRIPE_KEY,
  type RegulationKindKey,
  type RegulationMark,
} from "@/features/map/scene/groups/roadLines";
import {
  LEGAL_STRIPE_SWATCH,
  ONE_WAY_BAND_SWATCH,
  TURN_SIGN_SWATCH,
} from "@/features/map/layers/legalRestrictionPatterns";
import { hazardLegendSwatch } from "@/features/map/scene/groups/weatherDrawings";
import {
  REFERENCE_MARK_SWATCH,
  type ReferenceKindKey,
  type ReferenceMark,
} from "@/features/map/scene/groups/regulationReference";
import { POINT_LAYERS, pointIconScales, type PointAxis } from "@/lib/mapDisplay/pointLayers";
import { DISASTER_ELEMENTS, DISASTER_LAYER_ID, type DisasterElement } from "@/features/map/layers/dynamicWeather";

/** 凡例1本ぶん。1つのチップが複数の軸を持つことがある（事故は当事者と重大度）。 */
type SceneLegendAxis = {
  /** 地図チップのid（＝レイヤーの役割）。 */
  readonly layerId: string;
  /** 隠した行を覚えておく鍵。 */
  readonly axisId: string;
  /** 軸が1本だけなら見出しは空でよい（チップ名で足りる）。 */
  readonly label: string;
  readonly entries: readonly LegendEntry[];
};

/** 道の線の層ごとの凡例。鍵は層の鍵（チップのidと、隠した行を覚えておく鍵を兼ねる）。 */
export function roadLegendAxes(layers: readonly RoadMapLayerView[]): readonly SceneLegendAxis[] {
  return layers.map((layer) => ({
    layerId: layer.id,
    axisId: layer.id,
    // 見出しはチップ名で足りる（軸が1本しかない）。
    label: "",
    entries: roadTrackRows(layer).map((row) => ({ ...row, line: true as const })),
  }));
}

const LEGAL = mapDisplay.legalRestriction;

/** 規制の種類を描く絵ごとの、凡例の見本と説明。見本は地図と同じ色と形の模様（標識は地図の標識と同じ大きさ）。 */
const REGULATION_MARK_ENTRY: Record<RegulationMark, Omit<LegendEntry, "key" | "label">> = {
  stripe: {
    description: LEGAL.regulationStripeDescription,
    color: palette.semantic.legal_stripe,
    line: true,
    pattern: LEGAL_STRIPE_SWATCH,
  },
  band: {
    description: LEGAL.bandDescription,
    color: palette.semantic.one_way_band,
    line: true,
    pattern: ONE_WAY_BAND_SWATCH,
  },
  turnSign: {
    description: LEGAL.turnSignDescription,
    color: palette.semantic.one_way_band,
    diameterPx: LEGAL.turnSignSizePx,
    pattern: TURN_SIGN_SWATCH,
  },
};

/** 層「自転車の通行規制」の凡例。いつも通れない道の縞の行と、規制の種類ごとの行（並びと名前は種類の宣言のまま）。 */
export function legalRestrictionLegendAxis(): SceneLegendAxis {
  const kinds = Object.entries(LEGAL.regulationKinds) as [RegulationKindKey, { label: string; mark: RegulationMark }][];
  return {
    layerId: LEGAL.layerId,
    axisId: LEGAL.layerId,
    label: "",
    entries: [
      { key: LEGAL_ALWAYS_STRIPE_KEY, ...REGULATION_MARK_ENTRY.stripe, ...LEGAL.stripeLegend },
      ...kinds.map(([kind, { label, mark }]) => ({ key: kind, label, ...REGULATION_MARK_ENTRY[mark] })),
    ],
  };
}

const REFERENCE = mapDisplay.regulationReference;

/** 層「警察の台帳の交通規制（参考）」の凡例。規制の種類ごとの行（並びと名前は種類の宣言のまま）で、説明は種類を描く絵ごと。 */
export function regulationReferenceLegendAxis(): SceneLegendAxis {
  const kinds = Object.entries(REFERENCE.kinds) as [ReferenceKindKey, { label: string; mark: ReferenceMark }][];
  return {
    layerId: REFERENCE.layerId,
    axisId: REFERENCE.layerId,
    label: "",
    entries: kinds.map(([kind, { label, mark }]) => ({
      key: kind,
      label,
      color: palette.semantic.regulation_reference,
      description: REFERENCE.markDescriptions[mark],
      ...REFERENCE_MARK_SWATCH[mark],
    })),
  };
}

/** 最初に凡例で隠しておく行。区分の外の道を隠す層（`hide_missing_rows`）の、値の無い道の行（データなしを分ける層では
 * データなし、分けない層では該当なし）と、源泉が最初は隠すとした天気の要素の行（チップidの軸の、名前付きソースの行）と、
 * 宣言が地図に最初は出さないとした規制の種類の行。 */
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
    [
      LEGAL.layerId,
      Object.entries(LEGAL.regulationKinds).flatMap(([kind, spec]) => (spec.initiallyShown ? [] : [kind])),
    ],
  ]);
}

/** 点の凡例。**色見本を出すのは、地図の色式が読む先頭の軸だけ**で、見本は地図と同じ絵にする。2本目以降（重大度）は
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
    label: "表示する情報",
    entries: [...new Map(DISASTER_ELEMENTS.map((element) => [element.source, element]))].map(([source, element]) => ({
      key: source,
      label: element.label,
      description: element.description ?? undefined,
      ...disasterSwatch(element),
    })),
  };
}
