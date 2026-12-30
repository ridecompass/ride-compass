// @vitest-environment node
/**
 * `applyMapScene.ts`——当て直すとき、ソースを差し替えるか作り直すか。
 *
 * ここで見ないもの: レイヤーの段の順・表示・絞り込み・paint → `applyMapScene.test.ts`
 */
import { describe, expect, it } from "vitest";

import {
  applied,
  LANDCOVER_SOURCE,
  lineLayer,
  recordingMap,
  ROAD_TILES,
  roadsSource,
  scene,
} from "@/testing/mapSceneDeclarations";
import { tilesContent } from "./sceneBuilders";

describe("applyMapScene", () => {
  it("中身だけが変わったソースは作り直さずに差し替わり、作り直せない宣言が変わったソースは作り直されてレイヤーも戻る", () => {
    const { map, handle } = recordingMap();
    const layers = [lineLayer("axis-line", "observedLine")];
    const first = scene(layers);
    applied(map, first);
    const roads = map.getSource("roads");

    const nextTiles = ["https://tiles.test/v2/{z}/{x}/{y}.pbf"];
    const second = scene(layers, [roadsSource({ content: tilesContent(nextTiles) }), LANDCOVER_SOURCE]);
    applied(map, second, first);
    expect(map.getSource("roads")).toBe(roads);
    expect(handle.sourceContent("roads")?.tiles).toEqual(nextTiles);

    applied(map, scene(layers, [roadsSource({ spec: { type: "vector", maxzoom: 15 } }), LANDCOVER_SOURCE]), second);
    expect(map.getSource("roads")).not.toBe(roads);
    expect(handle.sourceSpec("roads")).toEqual({ type: "vector", maxzoom: 15, tiles: ROAD_TILES });
    expect(handle.layer("axis-line")?.paint).toEqual({ "line-color": "#111111" });
  });
});
