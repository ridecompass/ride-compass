// @vitest-environment node
/** 道の区間の線のタイルの宣言（生成物の`road_layers`）から、層ごとの配信先を作ること。差し替えるのはタイルのオリジンの
 * 読み取り口（`lib/tileBaseUrl.ts: tileBaseUrl`）だけ。 */
import { describe, expect, it, vi } from "vitest";

import regionTileConfig from "@/types/generated/region-tile-config.json";
import { ROAD_TILE_MAX_ZOOM } from "@/features/map/regionApi";

vi.mock("@/lib/tileBaseUrl", () => ({ tileBaseUrl: () => "https://tiles.example" }));

import { roadTilesFrom } from "./roadTiles";

describe("道の区間の線のタイルの宣言から作る配信先", () => {
  // 名簿へ層を足しても、frontend を変えずにその層の配信先とソースが出来る。
  const declarations = {
    ...regionTileConfig.road_layers,
    trial: { source_layer: "trial_lines", min_zoom: 9, timed: false, attribution: "試しの出典" },
    trial_timed: { source_layer: "trial_timed_lines", min_zoom: 11, timed: true, attribution: null },
  };

  it("層ごとに、名前の配信のURL・source-layer・ズーム・出典を持ち、路面タイルのコマの印は時刻で変わる層にだけ付ける", () => {
    const tiles = roadTilesFrom(declarations, "7-abc");

    expect(Object.keys(tiles)).toEqual(Object.keys(declarations));
    expect(tiles.trial).toEqual({
      urls: ["https://tiles.example/api/region/road-tiles/trial/{z}/{x}/{y}.pbf"],
      sourceLayer: "trial_lines",
      minZoom: 9,
      maxZoom: ROAD_TILE_MAX_ZOOM,
      attribution: "試しの出典",
    });
    expect(tiles.trial_timed).toEqual({
      urls: ["https://tiles.example/api/region/road-tiles/trial_timed/{z}/{x}/{y}.pbf?frame=7-abc"],
      sourceLayer: "trial_timed_lines",
      minZoom: 11,
      maxZoom: ROAD_TILE_MAX_ZOOM,
    });
  });
});
