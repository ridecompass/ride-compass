/**
 * `components/BaseMap/StaticMap.tsx`——線の範囲へ寄せて出す小さな基礎地図（地点の検索の候補の地図と、走行ログの走った線の地図が使う）。
 * 基礎地図が描けるまで読み込み中の札を出し、描ける前に失敗したら札を外す。線が全部入る範囲へ寄せ、作った地図へ呼ぶ側が載せる。
 *
 * ここで見ないもの: 候補のピンと現在地の印 → `features/route/PlaceSearch/PointSearch.test.tsx`、走った線 → `app/page.rideTrack.test.tsx`
 *
 * 差し替えたもの: 地図の描画（`maplibre-gl`。テスト環境に WebGL が無い）。
 */
import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("maplibre-gl", () => import("@/testing/maplibre"));

import StaticMap from "@/components/BaseMap/StaticMap";
import { mapOnScreen } from "@/testing/maplibre";

const PATHS = [
  [
    [139.7, 35.6],
    [139.8, 35.7],
  ],
  [[139.6, 35.65]],
];

function staticMap(paths: typeof PATHS, onCreate: () => void) {
  return (
    <StaticMap
      paths={paths}
      startZoom={12}
      padding={24}
      maxZoom={15}
      className="h-64"
      label="map"
      onCreate={onCreate}
    />
  );
}

describe("StaticMap", () => {
  const TILE_ERROR = { error: new Error("タイル1枚の失敗"), sourceId: "openmaptiles" };

  it.each([
    ["描ける前に失敗したら外す", [["error", undefined, false]]],
    [
      "スタイルが取れた後のタイル1枚の失敗では外さず、描けたら外す",
      [
        ["style.load", undefined, true],
        ["error", TILE_ERROR, true],
        ["load", undefined, false],
      ],
    ],
  ] as const)("基礎地図の読み込み中の札は、%s", (_, steps) => {
    render(staticMap(PATHS, vi.fn()));
    expect(screen.getByRole("status")).toBeInTheDocument();

    for (const [event, data, shown] of steps) {
      act(() => mapOnScreen().emit(event, data));
      expect(screen.queryByRole("status") !== null).toBe(shown);
    }
  });

  it("線が全部入る範囲へ寄せ、作った地図を呼ぶ側へ渡し、線が変わったら作り直す", () => {
    const onCreate = vi.fn();
    const { rerender } = render(staticMap([[[140.0, 36.0]]], onCreate));

    rerender(staticMap(PATHS, onCreate));

    expect(onCreate).toHaveBeenCalledTimes(2);
    expect(mapOnScreen().fits()).toEqual([
      {
        bounds: [
          [139.6, 35.6],
          [139.8, 35.7],
        ],
        maxZoom: 15,
      },
    ]);
  });
});
