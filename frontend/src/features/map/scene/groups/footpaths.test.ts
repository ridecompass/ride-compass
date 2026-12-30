// @vitest-environment node
/** 歩行者用の道の層が、タイルの道の種類（地物のプロパティ）から1本の道をどう描くか（種類ごとの線・凡例で隠した行・層を切ったとき・
 * 地の明るさ）。式は MapLibre と同じ評価器で評価する。 */
import { describe, expect, it } from "vitest";

import { matchesFilter } from "@/testing/mapExpressions";
import palette from "@/types/generated/palette.json";
import regionTileConfig from "@/types/generated/region-tile-config.json";

import { footpathLegendAxes } from "../legends";
import { FOOTPATH, FOOTPATH_KINDS, footpathGroup, type FootpathState } from "./footpaths";
import { roadTilesFrom } from "./roadTiles";

const TILES = roadTilesFrom(regionTileConfig.road_layers, null)[FOOTPATH.roadLayer];
const KINDS = FOOTPATH_KINDS.map(([kind]) => kind);

function build(state: Partial<FootpathState> = {}) {
  return footpathGroup.build({
    tiles: TILES,
    visible: { [FOOTPATH.layerId]: true },
    hiddenKeys: {},
    theme: "light",
    avoidance: null,
    ...state,
  });
}

/** 種類ごとの道1本ずつについて、描く線の層（出ている層だけ）の線の形（太さ・破線）。 */
function drawn(state: Partial<FootpathState> = {}) {
  const lines = build(state).layers.filter((layer) => layer.visible && layer.type === "line");
  return KINDS.map((kind) =>
    lines
      .filter((line) => matchesFilter(line.filter, { [FOOTPATH.kindProperty]: kind }))
      .map((line) => [line.paint["line-width"], line.paint["line-dasharray"] ?? null]),
  );
}

describe("歩行者用の道の層", () => {
  it("道を種類ごとに1つの層で、種類ごとに違う線の形で描く（歩道橋・地下道・階段を見分けられる）", () => {
    const shapes = drawn();

    expect(shapes.map((lines) => lines.length)).toEqual(KINDS.map(() => 1));
    expect(new Set(shapes.map((lines) => JSON.stringify(lines[0]))).size).toBe(KINDS.length);
  });

  it("凡例で隠した行の種類と、層を切っている間は描かない", () => {
    const [legend] = footpathLegendAxes("light", null);
    const hiddenKey = legend!.entries[0]!.key;

    expect(drawn({ hiddenKeys: { [legend!.axisId]: [hiddenKey] } }).map((lines) => lines.length)).toEqual(
      KINDS.map((kind) => (kind === hiddenKey ? 0 : 1)),
    );
    expect(drawn({ visible: {} }).flat()).toEqual([]);
  });

  it("暗い地図では暗い地用の色で描く", () => {
    const colors = new Set(
      build({ theme: "dark" }).layers.flatMap((layer) => (layer.type === "line" ? [layer.paint["line-color"]] : [])),
    );

    expect(colors).toEqual(new Set([palette.semantic_on_dark[FOOTPATH.color]]));
  });

  it("道路の色を避け方ごとにしている間は、この道の扱いの段の色で描き、凡例の行にその段の名前を添える", () => {
    const avoidance = { name: "段の名前", color: "#123456" };
    const colors = new Set(
      build({ avoidance }).layers.flatMap((layer) => (layer.type === "line" ? [layer.paint["line-color"]] : [])),
    );
    const [legend] = footpathLegendAxes("light", avoidance);

    expect(colors).toEqual(new Set([avoidance.color]));
    expect(legend!.entries.map((entry) => [entry.color, entry.note])).toEqual(
      KINDS.map(() => [avoidance.color, avoidance.name]),
    );
  });
});
