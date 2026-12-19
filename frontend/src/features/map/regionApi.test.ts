// @vitest-environment node
/**
 * `features/map/regionApi.ts`——地域のデータの口。地図ライブラリへ渡すタイルのURLと、backendを呼ぶ口
 * （道の窓・地図が塗るレンズの道ごとの材料）。入口は公開の関数。差し替えるのは網（msw）とタイルのオリジンの
 * 読み取り口（`lib/tileBaseUrl.ts: tileBaseUrl`）で、確かめるのは戻り値と送った要求。
 *
 * ここで見ないもの:
 * - タイルのオリジンの決め方 → `lib/tileBaseUrl.test.ts`
 * - パスの`{名前}`の埋め方 → `lib/apiPath.ts`を通る全URLが同じで、ここでは結果のURLだけを見る
 * - 失敗の文言の組み立て・通信の失敗の包み直し → `lib/apiClient.test.ts`
 * - 道の窓の値を画面へ出すこと → `features/map/MapView/RoadInspectorPopup.test.tsx`
 * - レンズのタイルのURLへ条件を載せること → `features/map/lensTiles.test.ts`
 */
import { describe, expect, it, vi } from "vitest";

import { onBackend } from "@/testing/backendServer";
import type { PointTileLayer } from "@/lib/mapDisplay/pointLayers";
import regionTileConfig from "@/types/generated/region-tile-config.json";

vi.mock("@/lib/tileBaseUrl", () => ({ tileBaseUrl: () => "https://tiles.example" }));

import * as api from "./regionApi";

describe("タイルのURL", () => {
  it("道の区間の線のタイルは、1つの配信のパスにレイヤー名と、地図ライブラリが埋める{z}/{x}/{y}を持つ", () => {
    const [layer] = Object.keys(regionTileConfig.road_layers);

    expect(api.roadTileUrl(layer)).toBe(`https://tiles.example/api/region/road-tiles/${layer}/{z}/{x}/{y}.pbf`);
  });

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

describe("押した道の事実（fetchRoadInspection）", () => {
  it("押した地物の鍵を backend の項目名で送り、答えを返す", async () => {
    const result = { highway: "residential", tags: {}, section: null };
    const sent = onBackend("POST", "/api/region/road-inspector", () => Response.json(result));

    await expect(api.fetchRoadInspection("123-4")).resolves.toEqual(result);

    expect(sent.map(({ body }) => body)).toEqual([{ feature_key: "123-4" }]);
  });
});
