/**
 * `useLayerDataStatus.ts`——表示中のレイヤーごとに取得状態（取得中・空・失敗）を地図のソースから数え、変わったときだけ
 * 知らせ、失敗は新しい取得が始まったときか、範囲が動いて読み込みが落ち着いたときにだけ解除すること。空かはタイルが
 * 届くたびには数えないこと（数えると、地図をずらす・項目を切り替えるたびに数える回数が増える）。空かは描くタイルの地物の
 * 索引の件数で決め、地物をほどかないこと（ほどくと、地図が止まるたびに読み込み済みの全タイルの地物をほどいて重くなる）。
 *
 * 地図は状態を読むメソッドと、描くタイルの地物の索引（層ごとの件数だけで、地物をほどく口を持たない）の模擬で与える。
 *
 * ここで見ないもの:
 * - 同じタイルを分け合うレイヤーの地物を1回だけ数えること → 地図を読むだけの呼び出しの回数で、知らせる状態に出ない
 *   （testing.md「確かめる高さ」の読むだけの相手の箇条）
 * - 追っていないソースの失敗を無視すること → 追っていないソースはどのレイヤーにも当たらず、無視しなくても知らせる
 *   状態が変わらない
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { LayerDataStatusByLayer, MapLayerId } from "@/features/map/layers/mapLayers";
import { useLayerDataStatus } from "./useLayerDataStatus";

type Args = Parameters<typeof useLayerDataStatus>[0];

interface FakeMapState {
  added?: string[];
  unloaded?: string[];
  empty?: string[];
}

type FakeMap = NonNullable<Args["mapRef"]["current"]>;

/** 描くタイルは2枚で、1枚目はいつもその層が0件、2枚目は空と言われていなければ地物を持つ。まだ届いていないタイルも1枚混ぜる。 */
function fakeTileIndex(state: FakeMapState): FakeMap["style"] {
  const tiles = (sourceId: string, sourceLayer: string) => ({
    getRenderableIds: () => ["pending", "zero", "some"],
    getTileByID: (tileId: string) => {
      if (tileId === "pending") return { latestFeatureIndex: null };
      const length = tileId === "some" && !(state.empty ?? []).includes(`${sourceId}/${sourceLayer}`) ? 3 : 0;
      return { latestFeatureIndex: { rawTileData: {}, loadVTLayers: () => ({ [sourceLayer]: { length } }) } };
    },
  });
  return {
    tileManagers: Object.fromEntries(
      SOURCES.flatMap(({ sourceId, sourceLayer }) => (sourceLayer ? [[sourceId, tiles(sourceId, sourceLayer)]] : [])),
    ),
  };
}

function fakeMap(state: FakeMapState): FakeMap {
  return {
    getSource: (id) => (state.added === undefined || state.added.includes(id) ? {} : undefined),
    isSourceLoaded: (id) => !(state.unloaded ?? []).includes(id),
    style: fakeTileIndex(state),
  };
}

const id = (key: string) => key as MapLayerId;
/** 2つのレイヤーが同じタイルを分け合い、1つは別のタイル、1つはsource-layerの無いラスタ。 */
const SOURCES: Args["layerDataSources"] = [
  { key: id("a"), sourceId: "road", sourceLayer: "lines" },
  { key: id("b"), sourceId: "road", sourceLayer: "lines" },
  { key: id("c"), sourceId: "points", sourceLayer: "poi" },
  { key: id("raster"), sourceId: "relief" },
];
const ALL_ON = { a: true, b: true, c: true, raster: true } as Partial<Record<MapLayerId, boolean>>;

function renderStatus(state: FakeMapState, visibility: Partial<Record<MapLayerId, boolean>> = ALL_ON) {
  const onChange = vi.fn<(status: LayerDataStatusByLayer) => void>();
  const map = fakeMap(state);
  const { result } = renderHook(() =>
    useLayerDataStatus({
      mapRef: { current: map },
      layerDataSources: SOURCES,
      getVisibility: () => visibility,
      onChange,
    }),
  );
  return { hook: () => result.current, onChange, state };
}

describe("useLayerDataStatus（数え方）", () => {
  it("表示中のレイヤーだけを、失敗＞取得中＞空の順で判定し、正常なものはキーを持たない", () => {
    const state = { unloaded: ["points"], empty: ["road/lines"] };
    const all = renderStatus(state);
    act(() => {
      all.hook().markSourceErrored("relief");
      all.hook().recompute();
    });
    expect(all.onChange).toHaveBeenLastCalledWith({ a: "empty", b: "empty", c: "loading", raster: "error" });

    const onlyC = renderStatus(state, { [id("c")]: true });
    act(() => onlyC.hook().recompute());
    expect(onlyC.onChange).toHaveBeenLastCalledWith({ c: "loading" });

    const healthy = renderStatus({});
    act(() => healthy.hook().recompute());
    expect(healthy.onChange).not.toHaveBeenCalled();
  });

  it("ソースがまだ地図に無いレイヤーは数えない。source-layerの無いラスタは空と判定しない", () => {
    const { hook, onChange } = renderStatus({ added: ["relief"], empty: ["relief/undefined"] });
    act(() => hook().recompute());
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("useLayerDataStatus（知らせ方と解除）", () => {
  it("新しい取得が始まったら失敗を解除する。0件かはタイルが届くたびには数えず、数え直すまで前の判定のまま", () => {
    const { hook, onChange, state } = renderStatus({ empty: ["road/lines"] });
    act(() => hook().markSourceErrored("road"));
    act(() => hook().clearSourceLoading("road"));
    act(() => {
      for (let i = 0; i < 5; i++) hook().notifySourceData("road");
    });
    expect(onChange).toHaveBeenLastCalledWith({});
    act(() => hook().recompute());
    expect(onChange).toHaveBeenLastCalledWith({ a: "empty", b: "empty" });

    state.empty = [];
    act(() => hook().notifySourceData("road"));
    expect(onChange).toHaveBeenLastCalledWith({ a: "empty", b: "empty" });
    act(() => hook().recompute());
    expect(onChange).toHaveBeenLastCalledWith({});
  });

  it("前に空と数えたソースが失敗から戻ると、数え直さずに空へ戻す", () => {
    const { hook, onChange } = renderStatus({ empty: ["road/lines"] });
    act(() => hook().recompute());
    act(() => hook().markSourceErrored("road"));
    expect(onChange).toHaveBeenLastCalledWith({ a: "error", b: "error" });
    act(() => hook().clearSourceLoading("road"));
    expect(onChange).toHaveBeenLastCalledWith({ a: "empty", b: "empty" });
  });

  it("範囲が動いて読み込みが落ち着いたソースだけ失敗を解除し、読み込み中のソースの失敗は残す", () => {
    const { hook, onChange, state } = renderStatus({});
    act(() => {
      hook().markSourceErrored("road");
      hook().markSourceErrored("points");
    });
    state.unloaded = ["points"];
    act(() => hook().settleViewport());
    expect(onChange).toHaveBeenLastCalledWith({ c: "error" });
  });

  it("地図から消えたソース（塗るのをやめたレンズのタイル）の失敗は、範囲が動いたときに外す", () => {
    const { hook, onChange, state } = renderStatus({ unloaded: ["points"] });
    act(() => hook().markSourceErrored("points"));
    state.added = ["road", "relief"];
    act(() => hook().settleViewport());

    state.added = undefined;
    act(() => hook().recompute());
    expect(onChange).toHaveBeenLastCalledWith({ c: "loading" });
  });
});
