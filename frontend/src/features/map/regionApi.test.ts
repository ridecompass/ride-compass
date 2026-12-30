// @vitest-environment node
/**
 * `features/map/regionApi.ts`——地図ライブラリへ渡すタイルのURL。入口は公開の関数。差し替えるのはタイルのオリジンの
 * 読み取り口（`lib/tileBaseUrl.ts: tileBaseUrl`）で、確かめるのは戻り値。
 *
 * ここで見ないもの:
 * - タイルのオリジンの決め方 → `lib/tileBaseUrl.test.ts`
 * - 道の区間の線のタイルのURL → `features/map/scene/groups/roadTiles.test.ts`（宣言から作る配信先として見る）
 * - パスの綴りと`{名前}`の埋め方 → `lib/apiPath.ts: apiPath`の型と、それを通る全URL
 * - 押した道の要求のパスと項目名 → `lib/apiClient.ts: backendApi`の型
 * - 道の窓の値を画面へ出すこと → `features/map/MapView/RoadInspectorPopup.test.tsx`
 * - レンズのタイルのURLへ条件を載せること → `features/map/lensTiles.test.ts`
 */
import { describe, expect, it, vi } from "vitest";

import type { PointTileLayer } from "@/lib/mapDisplay/pointLayers";
import regionTileConfig from "@/types/generated/region-tile-config.json";

vi.mock("@/lib/tileBaseUrl", () => ({ tileBaseUrl: () => "https://tiles.example" }));

import * as api from "./regionApi";

describe("タイルのURL", () => {
  it("点のタイルは、1つの配信のパスにレイヤー名を持つ", () => {
    const [layer] = Object.keys(regionTileConfig.point_layers) as PointTileLayer[];

    expect(api.pointTileUrl(layer)).toBe(`https://tiles.example/api/region/point-tiles/${layer}/{z}/{x}/{y}.pbf`);
  });

  it("土地被覆のタイルは、生成物の世代で組み立てる", () => {
    expect(api.landcoverTileUrl()).toBe(
      `https://tiles.example/api/region/landcover-tiles/{z}/{x}/{y}.png?v=${regionTileConfig.landcover.tile_version}`,
    );
  });
});
