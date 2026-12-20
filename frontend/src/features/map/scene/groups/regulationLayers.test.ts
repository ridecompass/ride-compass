// @vitest-environment node
/** 道に規制を描く層が、タイルの値（地物のプロパティ）から1本の道・1つの点をどう描くか（縞・帯・曲がる所の標識・層を切ったとき）。
 * 凡例の行と地図の食い違いは `legends.test.ts` が見る。式は MapLibre と同じ評価器で評価する。 */
import { describe, expect, it } from "vitest";

import { REGULATION, REGULATION_LAYERS, type RegulationLayer } from "@/lib/mapDisplay/regulationLayers";
import { evaluateExpression as evaluate, matchesFilter } from "@/testing/mapExpressions";
import type { MapTheme } from "@/lib/mapTheme";
import palette from "@/types/generated/palette.json";
import regionTileConfig from "@/types/generated/region-tile-config.json";

import { regulationGroup, type RegulationState } from "./regulationLayers";
import { roadTileSourceId, roadTilesFrom } from "./roadLines";

const TILES = roadTilesFrom(regionTileConfig.road_layers, null);

function build(layer: RegulationLayer, state: Partial<RegulationState> = {}) {
  return regulationGroup.build({
    tiles: TILES,
    visible: { [layer.id]: true },
    hiddenKeys: {},
    roadWidth: () => ["literal", 1],
    theme: "light",
    cited: false,
    ...state,
  });
}

/** 層`layer`の、絵`mark`で描く最初の種類の、`kindProperty`の最初の値。 */
function valueOf(layer: RegulationLayer, mark: string): string {
  return Object.values(layer.kinds).find((kind) => kind.mark === mark)!.values[0]!;
}

describe.each(REGULATION_LAYERS.map((layer) => [layer.id, layer] as const))("%s", (_id, layer) => {
  const roles = ["stripe", "along", "against"].map((part) => `${layer.id}-${part}`);
  // 縞の種類の道・道の向きにだけ走れる道（帯の種類の値も持つ）・逆向きにだけ走れる道・どれでもない道。
  const roads = [
    { [layer.kindProperty]: valueOf(layer, "stripe") },
    { [REGULATION.oneWayProperty]: REGULATION.oneWayAlong, [layer.kindProperty]: valueOf(layer, "band") },
    { [REGULATION.oneWayProperty]: REGULATION.oneWayAgainst },
    {},
  ];

  /** 縞・道の向きの帯・逆向きの帯の層ごとに、描く道の添字。出ていない層は null。 */
  function drawn(state: Partial<RegulationState> = {}) {
    const built = build(layer, state);
    return roles.map((role) => {
      const line = built.layers.find((candidate) => candidate.role === role)!;
      return line.visible
        ? roads.flatMap((properties, index) => (matchesFilter(line.filter, properties) ? [index] : []))
        : null;
    });
  }

  it("通れない道に縞を、一方通行の道に走れる向きの帯をそれぞれ1つの層で描き、走れる向きを持つ道には縞を描かない", () => {
    expect(drawn()).toEqual([[0], [1], [2]]);
  });

  it("層を切っている間は描かず、背景の地図の道の太さが分からない間も描く（縞は安全の印なので消さない）", () => {
    expect(drawn({ visible: {} })).toEqual([null, null, null]);
    expect(drawn({ roadWidth: null })).toEqual([[0], [1], [2]]);
  });
});

describe.each(
  REGULATION_LAYERS.flatMap((layer) => (layer.turn.style === "sign" ? [[layer.id, layer, layer.turn] as const] : [])),
)("%s の曲がる所の標識", (_id, layer, turn) => {
  it("標識の点にだけ、通れる向きの組の絵を、入る向きに回して描く", () => {
    const built = build(layer);
    const sign = built.layers.find((entry) => entry.role === `${layer.id}-turn`)!;
    const images = new Set(built.images?.map((image) => image.id));
    const combos = Object.keys(turn.values);
    const points = combos.map((combo) => ({ [turn.property]: combo, [turn.bearingProperty]: 90 }));
    const road = { [layer.kindProperty]: valueOf(layer, "stripe") };

    expect(points.map((properties) => images.has(evaluate(sign.layout!["icon-image"], properties) as string))).toEqual(
      combos.map(() => true),
    );
    expect(evaluate(sign.layout!["icon-rotate"], points[0]!)).toBe(90);
    expect([road, points[0]!].map((properties) => matchesFilter(sign.filter, properties, 1))).toEqual([false, true]);
    expect([
      sign.visible,
      build(layer, { visible: {} }).layers.find((entry) => entry.role === sign.role)!.visible,
    ]).toEqual([true, false]);
  });
});

describe.each(REGULATION_LAYERS.map((layer) => [layer.id, layer] as const))("%s の地の明るさ", (_id, layer) => {
  /** 地の明るさ`theme`の地図の、この層がタイルに描く縞・帯の絵の id と、点（一時停止・白抜きの丸）の色。 */
  function look(theme: MapTheme) {
    const own = build(layer, { theme }).layers.filter(
      (entry) =>
        entry.source === roadTileSourceId(layer.roadLayer) &&
        entry.role.startsWith(`${layer.id}-`) &&
        !entry.hitTargets,
    );
    return {
      patterns: own.flatMap((entry) => (entry.type === "line" ? [entry.paint["line-pattern"]] : [])),
      colors: new Set(
        own.flatMap((entry) =>
          entry.type === "circle"
            ? [entry.paint["circle-color"], entry.paint["circle-stroke-color"] ?? entry.paint["circle-color"]]
            : [],
        ),
      ),
    };
  }

  // 地図は同じ id の絵を描き直さないので、暗い地図の絵が明るい地図と同じ id だと、明るい地図の色のまま残る。
  it("暗い地図では、点を暗い地用の色で、縞・帯を明るい地図と別の絵で描く", () => {
    const light = look("light");
    const dark = look("dark");
    const points = layer.stop !== null || layer.turn.style === "ring";

    expect(dark.colors).toEqual(new Set(points ? [palette.semantic_on_dark[layer.colors.band]] : []));
    expect(dark.patterns.filter((id) => light.patterns.includes(id))).toEqual([]);
  });
});
