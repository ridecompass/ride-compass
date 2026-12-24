/**
 * 地図の見え方のフックが、レンズ・レイヤーの表示・凡例で隠した行の状態を持ち、そこから地図への値と操作部品への値を
 * 導くことを見る（docs/modules/frontend/map-axis-coloring.md・static-map-layers.md）。画面の設定・費用の軸の一覧・時刻の
 * コマ・気象の配信元への要求は網の層で応え、取得のフックも間引きも本物を通す。
 *
 * ここで見ないもの: レンズから導く凡例・選択肢・条件の文の中身（`lens.test.ts`）、チップの組み立て（`overlayChips.test.ts`）、
 * 隠した行の保存先の読み書き（`legendFilters.test.ts`）、気象の描画内容と取得状態（`useDynamicWeatherLayers.test.ts`）、
 * チップへ出すデータの取得の状態と案内（`useMapView.layerStatus.test.ts`）。
 */
import { translate } from "@/i18n/config";
import { act, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { REGULATION_LAYERS } from "@/lib/mapDisplay/regulationLayers";
import { LEGEND_NO_DATA_KEY } from "@/lib/mapDisplay/mapColorLegend";
import { UNSELECTED_LENS_ID } from "@/lib/mapDisplay/routeStyleModes";
import { MAP_FETCH_DEBOUNCE_MS } from "@/hooks/useDebouncedValue";
import { onBackend } from "@/testing/backendServer";
import { WIDE_TIME_FRAMES } from "@/testing/timeFrames";
import { lensMapLayerId } from "@/features/map/layers/mapLayers";
import { FOOTPATH } from "@/features/map/scene/groups/footpaths";
import { chip, renderMapView, serve, VIEWPORT } from "@/testing/mapViewHook";
import { BEARING_FORMULA, costAxisCatalog, costAxisEntry } from "@/testing/costAxes";
import {
  AVOIDANCE_LEVELS,
  avoidanceRow,
  clientConfigResponse,
  roadClass,
  roadClassCatalog,
  roadMapLayer,
} from "@/testing/clientConfig";

import type { useMapView } from "./useMapView";
import { STANDARD_COST_PREFERENCE } from "@/lib/costPreference";

/** 既定の一覧（`TWO_COST_AXES`）のレンズ: 総合・登坂・振動。 */
const LENS_COUNT = 3;

afterEach(() => {
  vi.useRealTimers();
  window.localStorage.clear();
});

describe("useMapView", () => {
  it("ルートの区間が確定するまでは範囲を選べず地図全体に出し、確定後は既定でルート沿いだけ、地図全体を選べば地図全体に出す", async () => {
    serve();
    const { result, rerender } = renderMapView();
    await waitFor(() => expect(result.current.lensControl.axisOptions).toHaveLength(LENS_COUNT));
    act(() => result.current.lensControl.onLensChange("ascent"));
    expect(result.current.look).toMatchObject({ lens: "ascent", surroundingsShown: true });
    expect(result.current.overlayControls.range).toMatchObject({ routeOnly: false, selectable: false });

    rerender({ hasDetail: true });
    expect(result.current.look.surroundingsShown).toBe(false);
    expect(result.current.overlayControls.range).toMatchObject({ routeOnly: true, selectable: true });
    act(() => result.current.overlayControls.range.onChange(false));
    expect(result.current.look.surroundingsShown).toBe(true);
  });

  it("塗っているレンズだけタイルを読み、塗りに効く走る条件と、タイルを取れなかったことをレンズに出す", async () => {
    serve();
    const { result } = renderMapView();
    await waitFor(() => expect(result.current.lensControl.axisOptions).toHaveLength(LENS_COUNT));

    act(() => result.current.lensControl.onLensChange("ascent"));
    await waitFor(() => expect(result.current.look.lensTileUrl).toContain("/api/region/lens-tiles/ascent/"));
    act(() => result.current.look.onLayerDataStatusChange({ [lensMapLayerId("ascent")]: "error" }));

    expect(result.current.lensConditions).toEqual(["at", "speed_kmh"]);
    expect(result.current.lensControl.dataStatus).toBe("error");
  });

  it("コマの一覧が初めて届いたときは、塗っているレンズのタイルを待たずに取る", async () => {
    serve();
    let deliverFrames: () => void = () => {};
    const held = new Promise<void>((resolve) => (deliverFrames = resolve));
    onBackend("GET", "/api/region/time-frames", async () => {
      await held;
      return Response.json(WIDE_TIME_FRAMES);
    });
    const { result } = renderMapView();
    await waitFor(() => expect(result.current.lensControl.axisOptions).toHaveLength(LENS_COUNT));
    act(() => result.current.lensControl.onLensChange("ascent"));
    expect(result.current.look.lensTileUrl).toBeUndefined();

    deliverFrames();

    await waitFor(() => expect(result.current.look.roadSurfaceFrame).toBeDefined());
    expect(result.current.look.lensTileUrl).toBeTypeOf("string");
  });

  it.each([
    [null, null],
    [
      "2026-10-07T12:00",
      translate("common.previousRun.of", { from: "10/7 12:00", what: translate("common.previousRun.wind") }),
    ],
  ])(
    "出発時刻のレンズのコマが前に出た風の予報の素性%sを持てば、凡例にその但し書きを添える",
    async (previousRunFrom, notice) => {
      serve();
      onBackend("GET", "/api/region/time-frames", () =>
        Response.json({
          ...WIDE_TIME_FRAMES,
          lens: WIDE_TIME_FRAMES.lens.map((frame) => ({ ...frame, wind_previous_run_from: previousRunFrom })),
        }),
      );
      const { result } = renderMapView();
      await waitFor(() => expect(result.current.lensControl.axisOptions).toHaveLength(LENS_COUNT));

      act(() => result.current.lensControl.onLensChange("ascent"));
      await waitFor(() => expect(result.current.look.lensTileUrl).toBeTypeOf("string"));
      if (notice === null) expect(result.current.lensControl.caveat).toBeNull();
      else expect(result.current.lensControl.caveat).toContain(notice);
    },
  );

  it("レンズは総合と費用の軸の順に並び、選んだレンズの1kmあたりの負荷の秒を巡航速度と出発時刻の路面のコマつきで取り、凡例の下に段の境目の目安を出す", async () => {
    serve(
      undefined,
      costAxisCatalog(
        costAxisEntry("ascent", {
          label: "登坂",
          lens: { thresholds: [4] },
        }),
      ),
    );
    const { result } = renderMapView();
    await waitFor(() =>
      expect(result.current.lensControl.axisOptions.map((option) => option.id)).toEqual(["total", "ascent"]),
    );

    act(() => result.current.lensControl.onLensChange("ascent"));
    act(() => result.current.look.onViewportChange(VIEWPORT));

    await waitFor(() => expect(result.current.look.lensTileUrl).toBeTypeOf("string"));
    const query = new URL(result.current.look.lensTileUrl!).searchParams;
    expect([query.get("speed_kmh"), query.get("road_surface_frame")]).toEqual([
      "20",
      WIDE_TIME_FRAMES.road_surface[0].key,
    ]);
  });

  it("選んでいた軸を無効にすると、選んでいない状態で塗り、無効を戻すとまたその軸で塗る", async () => {
    serve();
    const { result, rerender } = renderMapView();
    await waitFor(() => expect(result.current.lensControl.axisOptions).toHaveLength(LENS_COUNT));
    act(() => result.current.lensControl.onLensChange("ascent"));

    rerender({ costPreference: { ...STANDARD_COST_PREFERENCE, disabled_axes: ["ascent"] } });
    expect(result.current.look.lens).toBe(UNSELECTED_LENS_ID);
    rerender({ costPreference: STANDARD_COST_PREFERENCE });
    expect(result.current.look.lens).toBe("ascent");
  });

  it.each([
    { case: "負荷の全体を無効にした間", costPreference: { ...STANDARD_COST_PREFERENCE, strength: 0 } },
    {
      case: "全部の軸を個別に無効にした間",
      costPreference: { ...STANDARD_COST_PREFERENCE, disabled_axes: ["ascent", "vibration"] },
    },
  ])("$case、数える軸が無いので、総合も選べず凡例も出さず、ルートの線を負荷で塗らない", async ({ costPreference }) => {
    serve();
    const { result, rerender } = renderMapView({ hasDetail: true });
    await waitFor(() => expect(result.current.lensControl.axisOptions).toHaveLength(LENS_COUNT));
    act(() => result.current.lensControl.onLensChange("total"));
    expect(result.current.lensControl.totalLabel).not.toBeNull();

    rerender({ costPreference });

    expect(result.current.lensControl).toMatchObject({
      lens: UNSELECTED_LENS_ID,
      totalLabel: null,
      legend: [],
      axisOptions: [],
    });
    expect(result.current.look).toMatchObject({ lens: UNSELECTED_LENS_ID, costsCounted: false });
  });

  it("走っていない間は地図を回しても走る向きを渡さず、取り直さない。走行中は実際に走る向きを10°刻みへ丸めて速度と渡し、方位磁針の印の条件に向きが入る", async () => {
    serve(
      undefined,
      costAxisCatalog(
        costAxisEntry("ascent", { map_lens: { formula: BEARING_FORMULA, material_conditions: ["at", "speed_kmh"] } }),
      ),
    );
    const { result, rerender } = renderMapView();
    // 総合と登坂。
    await waitFor(() => expect(result.current.lensControl.axisOptions).toHaveLength(2));
    act(() => result.current.lensControl.onLensChange("ascent"));

    act(() => result.current.look.onViewportChange({ ...VIEWPORT, bearing: 30 }));
    await waitFor(() => expect(result.current.look.lensTileUrl).toBeTypeOf("string"));
    expect(result.current.look.wayConditions).toEqual({ speed_kmh: 20 });
    const fetched = result.current.look.lensTileUrl;

    act(() => result.current.look.onViewportChange({ ...VIEWPORT, bearing: -42.5 }));
    expect(result.current.look.wayConditions).toEqual({ speed_kmh: 20 });
    // 間引きの待ちを越えてから、タイルのURLが変わっていない（取り直さない）ことを見る。
    await new Promise((resolve) => setTimeout(resolve, MAP_FETCH_DEBOUNCE_MS + 100));
    expect(result.current.look.lensTileUrl).toBe(fetched);

    expect(result.current.lensConditions).not.toContain("bearing_deg");
    rerender({ riding: { bearingDeg: 183, speedKmh: 15 } });
    expect(result.current.look.wayConditions).toEqual({ bearing_deg: 180, speed_kmh: 15 });
    expect(result.current.lensConditions).toContain("bearing_deg");
  });

  it("「絞り込みをすべて解除」が押せるのは地図に出しているものの凡例で隠している間だけで、出していないレイヤーの最初に隠す行は数えない", async () => {
    serve();
    const { result } = renderMapView();
    await waitFor(() => expect(chip(result, "surface")).toBeDefined());
    // 最初から出ていて最初に隠す行を持つチップ（災害・規制を描く層）を消し、最初に隠す行を持つチップをどれも出していない状態にする。
    act(() => result.current.overlayControls.onToggle("disaster", false));
    for (const layer of REGULATION_LAYERS) act(() => result.current.overlayControls.onToggle(layer.id, false));
    expect(chip(result, "surface")).toMatchObject({ on: false, legendDetails: [{ hiddenKeys: [LEGEND_NO_DATA_KEY] }] });
    expect(result.current.overlayControls.anyLegendHidden).toBe(false);

    act(() => result.current.overlayControls.onToggle("surface", true));

    expect(result.current.overlayControls.anyLegendHidden).toBe(true);
  });

  it("道路の色を避け方ごとにすると、層に無い行（いつも通れない道）は道の凡例に並べずにどの区分の道でも塗り、層の区分を全部隠すと塗りも消える", async () => {
    const layer = roadMapLayer("surface", { category: "roadCondition", classes: [roadClass("paved")] });
    serve(
      Response.json(
        clientConfigResponse({
          road_classes: roadClassCatalog({
            map_layers: [layer],
            avoidance: {
              levels: AVOIDANCE_LEVELS,
              sections: [
                { key: "legal", label: "決まり", short_label: null },
                { key: "surface", label: "路面", short_label: null },
              ],
              rows: [
                avoidanceRow("fixed.motorway", "fixed", { heading: "legal", default: "exclude", selectable: false }),
                avoidanceRow("surface.paved", "surface", { default: "avoid" }),
              ],
            },
          }),
        }),
      ),
    );
    const { result } = renderMapView();
    await waitFor(() => expect(chip(result, "surface")).toBeDefined());
    act(() => result.current.overlayControls.roadColoring.onChange("avoidance"));
    act(() => result.current.overlayControls.onToggle("surface", true));
    const motorwayShown = () => result.current.look.roadAvoidance.rows.find((row) => row.section === "fixed")?.shown;

    expect(chip(result, "surface")?.legendDetails?.[0].legend.map(({ key }) => key)).toEqual(["paved"]);
    expect(motorwayShown()).toBe(true);

    act(() => result.current.overlayControls.onLegendEntryToggle("surface", "paved"));

    await waitFor(() => expect(motorwayShown()).toBe(false));
  });

  it("道路の色を避け方ごとにしている間、段のチェックで歩行者用の道の段を外すと、歩行者用の道は段の色で塗らない", async () => {
    serve(
      Response.json(
        clientConfigResponse({ road_classes: roadClassCatalog({ avoidance: { levels: AVOIDANCE_LEVELS } }) }),
      ),
    );
    const { result } = renderMapView();
    act(() => result.current.overlayControls.roadColoring.onChange("avoidance"));
    await waitFor(() => expect(result.current.look.footpathAvoidance?.color).toBe("#aa0000"));

    act(() => result.current.overlayControls.roadColoring.onLevelCheck(FOOTPATH.avoidanceLevel, false));

    await waitFor(() => expect(result.current.look.footpathAvoidance).toBeNull());
  });

  it("値の無い道の行を最初は隠す層は、「データなし」を地図でも凡例でも隠して始め、凡例で出すと次に開いたときも出たまま", async () => {
    serve();
    const first = renderMapView();
    const hiddenOf = (result: { current: ReturnType<typeof useMapView> }) => ({
      legend: chip(result, "surface")?.legendDetails?.[0].hiddenKeys,
      map: result.current.look.hiddenLegendKeys.surface,
    });
    await waitFor(() =>
      expect(hiddenOf(first.result)).toEqual({ legend: [LEGEND_NO_DATA_KEY], map: [LEGEND_NO_DATA_KEY] }),
    );

    act(() => first.result.current.overlayControls.onLegendAxisSetHidden("surface", []));
    first.unmount();

    const { result } = renderMapView();
    await waitFor(() => expect(hiddenOf(result)).toEqual({ legend: [], map: [] }));
  });

  it("災害のチップは、浸水キキクルと同じ範囲に同じ段を重ねる大雨キキクルを隠して始め、凡例で隠した情報は描かず、絞り込み中に数える", () => {
    serve();
    const { result } = renderMapView();
    act(() => result.current.overlayControls.onToggle("disaster", true));
    expect(result.current.look.dynamicWeather.disaster?.heavyRain?.visible).toBe(false);
    expect(chip(result, "disaster")?.legendDetails?.[0].hiddenKeys).toEqual(["heavyRain"]);

    act(() => result.current.overlayControls.onLegendEntryToggle("disaster", "landslide"));

    expect(result.current.look.dynamicWeather.disaster?.landslide?.visible).toBe(false);
    expect(result.current.look.dynamicWeather.disaster?.inundation?.visible).toBe(true);
    expect(result.current.overlayControls.anyLegendHidden).toBe(true);
    expect(chip(result, "disaster")?.legendDetails?.[0].hiddenKeys).toEqual(["heavyRain", "landslide"]);
  });

  it("表示・レンズ・表示する範囲・地図の色・隠した行は、次に開いたときも残る", async () => {
    serve();
    const first = renderMapView({ hasDetail: true });
    await waitFor(() => expect(first.result.current.lensControl.axisOptions).toHaveLength(LENS_COUNT));
    act(() => first.result.current.overlayControls.onToggle("elevation", true));
    act(() => first.result.current.lensControl.onLensChange("ascent"));
    act(() => first.result.current.overlayControls.range.onChange(false));
    act(() => first.result.current.overlayControls.mapTheme.onChange("dark"));
    act(() => first.result.current.overlayControls.onLegendEntryToggle("disaster", "landslide"));
    first.unmount();

    const { result } = renderMapView({ hasDetail: true });

    await waitFor(() => expect(result.current.lensControl.lens).toBe("ascent"));
    expect(result.current.look.layerVisibility.elevation).toBe(true);
    expect(result.current.overlayControls.range.routeOnly).toBe(false);
    expect(result.current.look.mapTheme).toBe("dark");
    expect(chip(result, "disaster")?.legendDetails?.[0].hiddenKeys).toEqual(["heavyRain", "landslide"]);
  });

  it.each([
    { case: "地図がまだ範囲を知らせていなければ北が上", reported: null, bearing: 0 },
    { case: "地図が知らせた向き", reported: 30, bearing: 30 },
  ])("地図の向きは、地図が知らせた範囲の向きを返す: $case", ({ reported, bearing }) => {
    serve();
    const { result } = renderMapView();

    if (reported !== null) act(() => result.current.look.onViewportChange({ ...VIEWPORT, bearing: reported }));

    expect(result.current.bearing).toBe(bearing);
  });
});
