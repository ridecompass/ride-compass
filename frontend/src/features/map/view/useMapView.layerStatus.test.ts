/**
 * 地図の見え方のフックが、「地図に表示する情報」の一覧のチップと道路タブへ、レイヤーのデータの取得の状態と案内を出すこと（地図から上がる状態・
 * 気象の取得・縮尺）。画面の設定は網の層で応え、取得のフックも間引きも本物を通す。
 *
 * ここで見ないもの: レンズ・表示・凡例で隠した行の状態 → `useMapView.test.ts`
 */
import { act, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  ROAD_LINE_MIN_ZOOM,
  THIN_ROADS_OMITTED_NOTICE,
  TILE_ZOOM_TOO_WIDE_NOTICE,
} from "@/features/map/layers/mapLayers";
import { chip, mapViewConfig, renderMapView, serve, VIEWPORT } from "@/testing/mapViewHook";

afterEach(() => {
  window.localStorage.clear();
});

describe("useMapView のチップの取得の状態", () => {
  it("チップには、地図から上がる取得の状態と気象の取得の状態を合わせ、表示範囲のズームで出ないレイヤーに案内を出し、拡大の印を押すと案内が消える拡大率へ地図を寄せる", async () => {
    serve();
    const { result } = renderMapView();
    await waitFor(() => expect(chip(result, "surface")).toBeDefined());
    act(() => result.current.overlayControls.onToggle("disaster", true));

    act(() => result.current.look.onLayerDataStatusChange({ surface: "loading" }));
    act(() => result.current.look.onViewportChange({ ...VIEWPORT, zoom: 8 }));

    expect(chip(result, "surface")).toMatchObject({ dataStatus: "loading", notice: TILE_ZOOM_TOO_WIDE_NOTICE });
    expect(chip(result, "elevation")?.notice).toBeNull();
    await waitFor(() => expect(chip(result, "disaster")?.dataStatus).toBe("empty"));

    act(() => result.current.overlayControls.onZoomToLayer(chip(result, "surface")!.id));
    const zoom = result.current.zoomFocus!.zoom;
    act(() => result.current.look.onViewportChange({ ...VIEWPORT, zoom }));
    expect(chip(result, "surface")?.notice).toBeNull();
  });

  it.each([true, false])(
    "道路タブを出している間は、「地図に表示」が%sでも、拡大が足りず塗れないことを道路タブに出し、拡大の印で道の線を塗れる拡大率へ寄せる",
    async (onMap) => {
      serve();
      const { result } = renderMapView({ roadTabShown: true });

      act(() => result.current.roadTabMap.onChange(onMap));
      act(() => result.current.look.onViewportChange({ ...VIEWPORT, zoom: 8 }));

      await waitFor(() => expect(result.current.roadTabMap.notice).toBe(TILE_ZOOM_TOO_WIDE_NOTICE));
      act(() => result.current.roadTabMap.onZoomToMap());
      expect(result.current.zoomFocus).toEqual({ zoom: ROAD_LINE_MIN_ZOOM });
    },
  );

  // 細い道を描き始めるズームは画面の設定が配る。描く区分が無ければ配らない（null）。
  const DETAIL_ZOOM = 14;

  it.each([
    [DETAIL_ZOOM - 0.1, DETAIL_ZOOM, THIN_ROADS_OMITTED_NOTICE],
    [DETAIL_ZOOM, DETAIL_ZOOM, null],
    [DETAIL_ZOOM - 0.1, null, null],
  ])(
    "ズーム%sで細い道を描き始めるズームが%sなら、細い道を省く層（道の線・規制・参考の規制・レンズ）と道路タブの細い道の行に%sを出し、省かない層には出さない（細い道の行の拡大の印は描き始めるズームへ寄せる）",
    async (zoom, detailClassesMinZoom, notice) => {
      serve(mapViewConfig(detailClassesMinZoom));
      const { result } = renderMapView({ roadTabShown: true });
      await waitFor(() => expect(result.current.lensControl.axisOptions.length).toBeGreaterThan(0));
      await waitFor(() => expect(chip(result, "surface")).toBeDefined());
      act(() => result.current.lensControl.onLensChange("ascent"));
      await waitFor(() => expect(result.current.look.lensTileUrl).toBeTypeOf("string"));

      act(() => result.current.look.onViewportChange({ ...VIEWPORT, zoom }));

      const caveats = ["surface", "bicycleRestriction", "regulationReference", "elevation"].map(
        (id) => chip(result, id)?.caveat,
      );
      expect(caveats).toEqual([notice ?? undefined, notice ?? undefined, notice ?? undefined, undefined]);
      expect(result.current.roadTabMap.notice).toBeNull();
      expect(result.current.roadTabMap.detailRowsNotice).toBe(notice);
      expect(result.current.lensControl.caveat).toBe(notice);
      act(() => result.current.roadTabMap.onZoomToDetailRows());
      expect(result.current.zoomFocus).toEqual(detailClassesMinZoom === null ? null : { zoom: detailClassesMinZoom });
    },
  );
});
