/**
 * 地図の見え方のフックが、「地図に表示する情報」の一覧のチップへ、レイヤーのデータの取得の状態と案内を出すこと（地図から上がる状態・
 * 気象の取得・縮尺）。画面の設定は網の層で応え、取得のフックも間引きも本物を通す。
 *
 * ここで見ないもの: レンズ・表示・凡例で隠した行の状態 → `useMapView.test.ts`
 */
import { act, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TILE_ZOOM_TOO_WIDE_NOTICE } from "@/features/map/layers/mapLayers";
import { chip, renderMapView, serve, VIEWPORT } from "@/testing/mapViewHook";

afterEach(() => {
  window.localStorage.clear();
});

describe("useMapView のチップの取得の状態", () => {
  it("チップには、地図から上がる取得の状態と気象の取得の状態を合わせ、表示範囲のズームで出ないレイヤーに案内を出し、拡大の印を押すと案内が消える拡大率へ地図を寄せる", async () => {
    serve();
    const onZoomTo = vi.fn();
    const { result } = renderMapView({ onZoomTo });
    await waitFor(() => expect(chip(result, "surface")).toBeDefined());
    act(() => result.current.overlayControls.onToggle("disaster", true));

    act(() => result.current.look.onLayerDataStatusChange({ surface: "loading" }));
    act(() => result.current.look.onViewportChange({ ...VIEWPORT, zoom: 8 }));

    expect(chip(result, "surface")).toMatchObject({ dataStatus: "loading", notice: TILE_ZOOM_TOO_WIDE_NOTICE });
    expect(chip(result, "elevation")?.notice).toBeNull();
    await waitFor(() => expect(chip(result, "disaster")?.dataStatus).toBe("empty"));

    act(() => result.current.overlayControls.onZoomToLayer(chip(result, "surface")!.id));
    const [zoom] = onZoomTo.mock.calls[0];
    act(() => result.current.look.onViewportChange({ ...VIEWPORT, zoom }));
    expect(chip(result, "surface")?.notice).toBeNull();
  });
});
