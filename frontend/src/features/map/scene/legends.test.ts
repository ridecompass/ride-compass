// @vitest-environment node
/** 凡例の見本が、地図に実際に描かれるものだけを示すこと。 */
import { describe, expect, it } from "vitest";

import { POINT_ICONS, pointAxisKey, pointGroup } from "@/features/map/scene/groups/points";
import type { PointGlyph } from "@/lib/mapDisplay/legendFilter";
import { POINT_LAYERS } from "@/lib/mapDisplay/pointLayers";
import { pointIconParts } from "@/components/PointIconSwatch/PointIconSwatch";
import { LEGEND_NO_DATA_KEY } from "@/lib/mapDisplay/mapColorLegend";
import { evaluateExpressionAtZoom as evaluateAt, matchesFilter } from "@/testing/mapExpressions";
import { POINT_TILES } from "@/testing/mapSceneDeclarations";
import { mapDisplay } from "@/types/generated/mapDisplay";

import { ROAD_OTHER_KEY } from "@/lib/mapDisplay/roadTracks";
import { roadClass, roadMapLayer } from "@/testing/clientConfig";
import type { RoadMapLayerView } from "@/types/route";

import { regulationGroup } from "./groups/regulationLayers";
import { roadTilesFrom } from "./groups/roadTiles";
import regionTileConfig from "@/types/generated/region-tile-config.json";
import { REGULATION, REGULATION_LAYERS, REGULATION_REST_KEY } from "@/lib/mapDisplay/regulationLayers";
import { initiallyHiddenLegendKeys, pointLegendAxes, regulationLegendAxes, roadLegendAxes } from "./legends";

// 道の層はテストが組む（本番の区分は管理DBが持つ）。データなしを分ける層と分けない層を1つずつ持つ。
const SURFACE_LAYER = roadMapLayer("surface", {
  has_no_data: true,
  classes: [roadClass("paved"), roadClass("unpaved")],
});
const TUNNEL_LAYER = roadMapLayer("tunnel", { hide_missing_rows: true, classes: [roadClass("tunnel")] });

function pointLayerOf(role: string, hiddenKeys: Readonly<Record<string, readonly string[]>> = {}) {
  const layers = pointGroup.build({ tiles: POINT_TILES, visible: { [role]: true }, hiddenKeys, nearPath: null }).layers;
  const layer = layers.find((l) => l.role === role);
  if (layer === undefined) throw new Error(`${role} の層が無い`);
  return layer;
}

/** 凡例の軸が属する、点のレイヤーの宣言。 */
function declaredPointLayer(axis: { layerId: string }) {
  const layer = POINT_LAYERS.find((candidate) => candidate.attr_id === axis.layerId);
  if (layer === undefined) throw new Error(`${axis.layerId} の点のレイヤーが無い`);
  return layer;
}

/** 寄せた地図の倍率（どの層も描く）。 */
const NEAR_ZOOM = 20;

describe("点の凡例", () => {
  const axes = pointLegendAxes();

  it.each(axes)("$axisId の見本は地図の点に現れる", (axis) => {
    const pointLayer = declaredPointLayer(axis);
    const layout = pointLayerOf(axis.layerId).layout as Record<string, unknown>;
    const [colorAxis] = pointLayer.display_axes;
    const ownAxis = pointLayer.display_axes.find((candidate) => pointAxisKey(pointLayer, candidate) === axis.axisId);
    for (const entry of axis.entries) {
      if (entry.diameterPx === undefined) {
        expect(POINT_ICONS).toContainEqual(expect.objectContaining({ color: entry.color, glyph: entry.glyph }));
      } else {
        // 点の大きさの見本は、地図のどの行の絵とも同じ外形で、地図の絵記号の大きさに現れる。
        const outlineOf = (color: string, glyph: PointGlyph) => (pointIconParts(color, glyph)[0] as { d: string }).d;
        for (const drawn of colorAxis.categories) {
          expect(entry.glyph && outlineOf(entry.color, entry.glyph)).toBe(outlineOf(drawn.color, drawn.glyph));
        }
        const category = ownAxis?.categories.find((candidate) => candidate.key === entry.key);
        const properties = {
          [colorAxis.property]: colorAxis.categories[0].values[0],
          ...(ownAxis === undefined || category === undefined ? {} : { [ownAxis.property]: category.values[0] }),
        };
        const scale = evaluateAt(layout["icon-size"], properties, NEAR_ZOOM) as number;
        expect(scale * mapDisplay.point.iconSizePx).toBeCloseTo(entry.diameterPx!);
      }
    }
  });

  // 地図は行の値ごとに登録した絵を引く。見本と違う色・絵記号の絵を引くと、凡例と地図の点が食い違う。
  const glyphAxes = axes.filter((axis) => axis.entries.some((entry) => entry.diameterPx === undefined));

  it("絵記号で描く点のレイヤーがある", () => {
    expect(glyphAxes.length).toBeGreaterThan(0);
  });

  it.each(glyphAxes)("$axisId: 行の値の点は、見本と同じ色・同じ絵記号の絵で描かれ、行ごとに違う絵になる", (axis) => {
    const layer = pointLayerOf(axis.layerId);
    const [colorAxis] = declaredPointLayer(axis).display_axes;
    const iconImage = (layer.layout as Record<string, unknown>)["icon-image"];
    const drawn = colorAxis.categories.map((category) => {
      const entry = axis.entries.find((candidate) => candidate.key === category.key);
      const images = category.values.map((value) =>
        POINT_ICONS.find((icon) => icon.id === evaluateAt(iconImage, { [colorAxis.property]: value }, NEAR_ZOOM)),
      );
      for (const image of images) {
        expect({ color: image?.color, glyph: image?.glyph }).toEqual({ color: entry?.color, glyph: entry?.glyph });
      }
      return images[0]?.id;
    });
    expect(new Set(drawn).size).toBe(drawn.length);
  });
});

// 「データなし」（プロパティが無い）と、区分の外の値（その他・該当なし）は別の行。データなしを分ける層だけが
// 「データなし」の行を持つ。
describe("道の線の凡例の受け皿", () => {
  it.each([
    { layer: SURFACE_LAYER, tail: [ROAD_OTHER_KEY, LEGEND_NO_DATA_KEY] },
    { layer: TUNNEL_LAYER, tail: [ROAD_OTHER_KEY] },
  ])("$layer.id: 区分の後に区分の外の行と（分けるなら）「データなし」が並ぶ", ({ layer, tail }) => {
    const [axis] = roadLegendAxes([layer]);
    const keys = axis.entries.map((entry) => entry.key);
    expect(keys).toEqual([...layer.classes.map((roadClass) => roadClass.key), ...tail]);
  });
});

describe("道の線の凡例の名前", () => {
  it("区分の略名を行の短い名前に持ち、名前は区分の名前のまま", () => {
    const layer = roadMapLayer("surface", {
      classes: [roadClass("unpaved", { label: "未舗装の道", short_label: "未舗装" }), roadClass("paved")],
    });
    const [axis] = roadLegendAxes([layer]);
    expect(axis!.entries.slice(0, 2).map(({ label, shortLabel }) => ({ label, shortLabel }))).toEqual([
      { label: "未舗装の道", shortLabel: "未舗装" },
      { label: "paved", shortLabel: null },
    ]);
  });
});

// 区分の外の道を隠す層は、値の無い道の行（データなしを分ける層ではデータなし、分けない層では該当なし）を最初から隠す。
describe("最初に隠す行", () => {
  it("区分の外の道を隠す層だけが、値の無い道の行を隠す", () => {
    const hiding = (layer: RoadMapLayerView) => ({ ...layer, hide_missing_rows: true });
    const layers = [hiding(SURFACE_LAYER), TUNNEL_LAYER, roadMapLayer("shown")];
    const hidden = initiallyHiddenLegendKeys(layers);
    const roadIds = new Set(layers.map((layer) => layer.id));
    expect(Object.fromEntries(Object.entries(hidden).filter(([id]) => roadIds.has(id)))).toEqual({
      surface: [LEGEND_NO_DATA_KEY],
      tunnel: [ROAD_OTHER_KEY],
    });
  });
});

type LegendAxis = ReturnType<typeof pointLegendAxes>[number];

function pointSamples(axis: LegendAxis): Map<string, Record<string, unknown>[]> {
  const layer = declaredPointLayer(axis);
  const own = layer.display_axes.find((candidate) => pointAxisKey(layer, candidate) === axis.axisId);
  if (own === undefined) throw new Error(`${axis.axisId} の点の軸が無い`);
  // 他の軸は先頭の行の値にしておく（隠すのはこの軸の行だけなので、他の軸では落ちない）。
  const rest = Object.fromEntries(layer.display_axes.map((other) => [other.property, other.categories[0].values[0]]));
  return new Map(
    own.categories.map((category) => [
      category.key,
      category.values.map((value) => ({ ...rest, [own.property]: value })),
    ]),
  );
}

// 凡例に出す行はどれも、チェックを外すとその行の地物だけが地図から消える。
describe("凡例の行ごとの絞り込み", () => {
  const cases = pointLegendAxes().flatMap((axis) => {
    const samples = pointSamples(axis);
    return axis.entries.map((entry) => ({
      axisId: axis.axisId,
      key: entry.key,
      samples,
      filter: pointLayerOf(axis.layerId, { [axis.axisId]: [entry.key] }).filter,
    }));
  });

  // 絞り込みが無い（undefined）レイヤーは、matchesFilter が全部通すものとして読む。
  it.each(cases)("$axisId の「$key」を隠すと、その行の地物だけが消える", ({ key, samples, filter }) => {
    const own = samples.get(key);
    if (own === undefined) throw new Error(`「${key}」の行に入る地物を作れない（分類にも受け皿にも当たらない）`);
    for (const properties of own) expect(matchesFilter(filter, properties, 1), JSON.stringify(properties)).toBe(false);
    const others = [...samples].flatMap(([otherKey, properties]) => (otherKey === key ? [] : properties));
    expect(others.length).toBeGreaterThan(0);
    for (const properties of others)
      expect(matchesFilter(filter, properties, 1), JSON.stringify(properties)).toBe(true);
  });
});

describe.each(
  REGULATION_LAYERS.map((layer, index) => [layer.id, layer, regulationLegendAxes("light")[index]!] as const),
)("%s の凡例", (_id, layer, axis) => {
  /** 行の鍵ごとの、その行に入る地物のタイルのプロパティ。種類の行は、種類の値の地物と、種類を描く絵の地物。 */
  function samplesOf(key: string): Record<string, unknown>[] {
    if (key === REGULATION_REST_KEY) return [{ [layer.kindProperty]: "どの種類の値でもない名前" }];
    const kind = layer.kinds[key]!;
    const turn = layer.turn;
    const marks: Record<string, Record<string, unknown>[]> = {
      stripe: [],
      stop: [],
      band: [
        { [REGULATION.oneWayProperty]: REGULATION.oneWayAlong },
        { [REGULATION.oneWayProperty]: REGULATION.oneWayAgainst },
      ],
      turn: turn.style === "sign" ? [{ [turn.property]: Object.keys(turn.values)[0], [turn.bearingProperty]: 0 }] : [],
    };
    return [...kind.values.map((value) => ({ [layer.kindProperty]: value })), ...marks[kind.mark]!];
  }

  /** 凡例で`hidden`の行を隠した地図に、地物`properties`が描かれるか。 */
  function drawn(hidden: readonly string[], properties: Record<string, unknown>): boolean {
    const { layers } = regulationGroup.build({
      tiles: roadTilesFrom(regionTileConfig.road_layers, null),
      visible: { [layer.id]: true },
      hiddenKeys: { [layer.id]: hidden },
      roadWidth: null,
      theme: "light",
      cited: false,
    });
    return layers.some(
      (entry) => entry.role.startsWith(`${layer.id}-`) && entry.visible && matchesFilter(entry.filter, properties),
    );
  }

  // チェックを外した行の地物だけが消えないと、凡例のチェックと地図が食い違う。
  it.each(axis.entries.map((entry) => entry.key))("「%s」を隠すと、その行の地物だけが消える", (key) => {
    const own = samplesOf(key);
    expect(own.length).toBeGreaterThan(0);
    for (const properties of own) expect(drawn([key], properties), JSON.stringify(properties)).toBe(false);
    const others = axis.entries.filter((entry) => entry.key !== key).flatMap((entry) => samplesOf(entry.key));
    expect(others.length).toBeGreaterThan(0);
    for (const properties of others) expect(drawn([key], properties), JSON.stringify(properties)).toBe(true);
  });
});

// 避け方の色で表示している間は、地図が塗るもの（避け方の行のある区分）だけを凡例に並べる。
describe("避け方の色で表示する間の道の線の凡例", () => {
  it("避け方の行のある区分だけを避け方の色と名前で並べる", () => {
    const [axis] = roadLegendAxes([SURFACE_LAYER], {
      classesOf: () => new Map([["unpaved", { name: "避ける", color: "#aa5500" }]]),
    });
    expect(axis!.entries.map(({ key, color, note }) => ({ key, color, note }))).toEqual([
      { key: "unpaved", color: "#aa5500", note: "避ける" },
    ]);
  });
});
