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
import { STANDARD_COST_PREFERENCE } from "@/lib/costPreference";

describe("タイルのURL", () => {
  it("道の区間の線のタイルは、1つの配信のパスにレイヤー名と、地図ライブラリが埋める{z}/{x}/{y}を持つ", () => {
    const [layer] = Object.keys(regionTileConfig.road_layers) as api.RoadTileLayer[];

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

describe("押した道の内訳（fetchAxisInspector）", () => {
  const CONDITIONS = {
    bearingDeg: 270,
    lensFrame: "v1-2026100110",
    roadSurfaceFrame: "7-abc",
    speedKmh: 22,
    paintedLensId: null,
  };

  it.each([{ ...STANDARD_COST_PREFERENCE, strength: 2, multipliers: { vibration: 0.5 }, disabled_axes: ["ascent"] }])(
    "押した地物の鍵と走行の条件と利用者の値を backend の項目名で送る: $strength",
    async (preference) => {
      const result = {
        highway: "residential",
        tags: {},
        lens: { painted: "along", along: null, against: null, surface: null },
      };
      const sent = onBackend("POST", "/api/region/road-inspector", () => Response.json(result));

      await expect(api.fetchRoadInspection("123-4", CONDITIONS, preference)).resolves.toEqual(result);

      expect(sent.map(({ body }) => body)).toEqual([
        {
          cost_preference: preference,
          feature_key: "123-4",
          bearing_deg: 270,
          frame: "v1-2026100110",
          road_surface_frame: "7-abc",
          wind: true,
          speed_kmh: 22,
        },
      ]);
    },
  );

  it("塗っているレンズを送り、出発時刻の風のコマが無ければ風を読まずに求めさせる", async () => {
    const sent = onBackend("POST", "/api/region/road-inspector", () => Response.json(null));

    await api.fetchRoadInspection(
      "123-4",
      { ...CONDITIONS, paintedLensId: "ascent", lensFrame: null },
      STANDARD_COST_PREFERENCE,
    );

    expect(sent.map(({ body }) => body)).toEqual([expect.objectContaining({ lens_id: "ascent", wind: false })]);
  });
});
