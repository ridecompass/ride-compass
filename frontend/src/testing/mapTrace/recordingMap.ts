/** 地図への呼び出しを順番に記録し、地図に載っているもの（レイヤー・ソース・地物の状態）を持つ代役。
 *
 * 受けるのは**地図の中身を変える呼び出しと、その判断に使う問い合わせ**だけで、
 * 描画そのものは行わない。`maplibre-gl` の地図の代役（`testing/maplibreStandIn/map.ts`）も、地図の中身の記録にこれを使う。
 */
import type { Map as MapLibreMap } from "maplibre-gl";

import { markBaseMapLoaded } from "@/components/BaseMap/baseMapStage";

interface TraceEntry {
  readonly call: string;
  readonly args: readonly unknown[];
}

interface FakeLayer {
  id: string;
  type: string;
  source?: string;
  sourceLayer?: string;
  minzoom?: number;
  maxzoom?: number;
  visibility: string;
  filter?: unknown;
  paint: Record<string, unknown>;
  layout: Record<string, unknown>;
}

export interface RecordingMap {
  /** 出た呼び出しの列（順序を持つ）。 */
  readonly trace: readonly TraceEntry[];
  /** いま載っているレイヤーのid（背面から前面の順）。 */
  layerOrder(): string[];
  layer(id: string): FakeLayer | undefined;
  sources(): string[];
  /** `addSource` に渡された宣言。 */
  sourceSpec(sourceId: string): unknown;
  /** ソースの今の中身（作ったときの宣言の `data`・`tiles` か、そのあと `setData`・`setTiles` で流し込んだもの）。 */
  sourceContent(sourceId: string): { data?: unknown; tiles?: readonly string[] } | undefined;
  /** スタイルを差し替えたときの状態（このアプリが足したものが消える）。 */
  dropEverything(): void;
  /** スタイルを読み込み直した状態にする。`layers` はスタイルが最初から持つレイヤー（背面から前面の順）で、undefined なら
   * 読み込み中（MapLibre と同じく `getStyle` が undefined を返す）。 */
  loadStyle(layers: readonly StyleLayer[] | undefined): void;
}

/** スタイルが持つレイヤー（`getStyle` が返す形）。 */
export interface StyleLayer {
  readonly id: string;
  readonly type: string;
  readonly source?: string;
  readonly "source-layer"?: string;
  readonly minzoom?: number;
  readonly maxzoom?: number;
  readonly filter?: unknown;
  readonly paint?: Readonly<Record<string, unknown>>;
  readonly layout?: Readonly<Record<string, unknown>>;
}

/**
 * `map`として実装へ渡す値と、記録を読む側のハンドルを返す。
 * `basemapLayerIds` は、スタイルが最初から持つ下地のレイヤー（背面から前面の順）。
 */
export function createRecordingMap(options: { basemapLayerIds?: readonly string[] } = {}) {
  const trace: TraceEntry[] = [];
  const fromStyle = (styleLayers: readonly StyleLayer[]): FakeLayer[] =>
    styleLayers.map((layer) => ({
      id: layer.id,
      type: layer.type,
      source: layer.source,
      sourceLayer: layer["source-layer"],
      minzoom: layer.minzoom,
      maxzoom: layer.maxzoom,
      ...(layer.filter === undefined ? {} : { filter: layer.filter }),
      visibility: "visible",
      paint: { ...layer.paint },
      layout: { ...layer.layout },
    }));
  let layers = fromStyle((options.basemapLayerIds ?? []).map((id) => ({ id, type: "background" })));
  let sources = new Map<string, unknown>();
  // **ソースの実体は id ごとに1つに保つ。** 実装側は「同じ中身なら流し込まない」の判定に
  // ソースのインスタンスを鍵として使うため、呼ぶたびに別物を返すと毎回作り直しになる。
  let sourceHandles = new Map<
    string,
    {
      readonly type: string;
      setData: (data: unknown) => void;
      setTiles: (tiles: string[]) => void;
      getClusterLeaves: (clusterId: number, limit: number, offset: number) => Promise<unknown[]>;
    }
  >();
  const content = new Map<string, { data?: unknown; tiles?: readonly string[] }>();
  let styleLoading = false;

  const record = (call: string, ...args: unknown[]) => {
    trace.push({ call, args });
  };
  const indexOf = (id: string) => layers.findIndex((layer) => layer.id === id);
  // MapLibreは、塗り・配置・絞り込みに null を渡すと、その指定を外して既定へ戻す（読み返すと undefined）。
  const assignOrDelete = (record: Record<string, unknown>, name: string, value: unknown) => {
    if (value === null || value === undefined) delete record[name];
    else record[name] = value;
  };
  const insert = (layer: FakeLayer, beforeId?: string) => {
    const at = beforeId ? indexOf(beforeId) : -1;
    if (at < 0) layers.push(layer);
    else layers.splice(at, 0, layer);
  };

  const operations = {
    getStyle: () =>
      styleLoading
        ? undefined
        : {
            layers: layers.map(({ id, type, source, sourceLayer, minzoom, maxzoom, filter, paint, layout }) => ({
              id,
              type,
              ...(source === undefined ? {} : { source }),
              ...(sourceLayer === undefined ? {} : { "source-layer": sourceLayer }),
              ...(minzoom === undefined ? {} : { minzoom }),
              ...(maxzoom === undefined ? {} : { maxzoom }),
              ...(filter === undefined ? {} : { filter }),
              ...(Object.keys(paint).length === 0 ? {} : { paint: { ...paint } }),
              ...(Object.keys(layout).length === 0 ? {} : { layout: { ...layout } }),
            })),
          },
    getLayer: (id: string) => layers[indexOf(id)],
    getLayersOrder: () => layers.map((layer) => layer.id),
    getSource: (id: string) => sourceHandles.get(id),
    // 記号の絵はブラウザのcanvasが要るため、「登録済み」を返して作らせない
    // （比べたいのはレイヤーの構成で、絵の中身ではない）。
    hasImage: () => true,
    addImage: () => {
      throw new Error("記号の絵は登録済みとして答えるので、足されることは無い");
    },

    addSource: (id: string, spec: unknown) => {
      record("addSource", id, spec);
      sources.set(id, spec);
      const { type, data, tiles } = spec as { type: string; data?: unknown; tiles?: readonly string[] };
      content.set(id, { data, tiles });
      sourceHandles.set(id, {
        type,
        setData: (data: unknown) => {
          record("setData", id, data);
          content.set(id, { ...content.get(id), data });
        },
        setTiles: (tiles: string[]) => {
          record("setTiles", id, tiles);
          content.set(id, { ...content.get(id), tiles });
        },
        // 代役は点を束ねないので、どの束もソースの点を全部持つとして答える。
        getClusterLeaves: async (_clusterId: number, limit: number, offset: number) =>
          ((content.get(id)?.data as { features?: unknown[] } | undefined)?.features ?? []).slice(
            offset,
            offset + limit,
          ),
      });
    },
    removeSource: (id: string) => {
      record("removeSource", id);
      sources.delete(id);
      sourceHandles.delete(id);
      content.delete(id);
    },
    addLayer: (
      spec: {
        id: string;
        type: string;
        source?: string;
        "source-layer"?: string;
        minzoom?: number;
        maxzoom?: number;
        paint?: unknown;
        layout?: unknown;
        filter?: unknown;
      },
      beforeId?: string,
    ) => {
      record("addLayer", spec.id, beforeId ?? null, spec);
      // MapLibreは、前に置く相手が無いレイヤーをエラーの出来事にして載せない。
      if (beforeId !== undefined && indexOf(beforeId) < 0) return;
      const { visibility, ...layout } = (spec.layout as Record<string, unknown>) ?? {};
      insert(
        {
          id: spec.id,
          type: spec.type,
          source: spec.source,
          sourceLayer: spec["source-layer"],
          minzoom: spec.minzoom,
          maxzoom: spec.maxzoom,
          // 作るときの宣言をそのまま持つ——既定で見えることにすると、
          // 「隠したまま作る」を実装が守っているかを見られない。
          visibility: typeof visibility === "string" ? visibility : "visible",
          ...(spec.filter === undefined ? {} : { filter: spec.filter }),
          paint: { ...((spec.paint as Record<string, unknown>) ?? {}) },
          layout,
        },
        beforeId,
      );
    },
    removeLayer: (id: string) => {
      record("removeLayer", id);
      const at = indexOf(id);
      if (at >= 0) layers.splice(at, 1);
    },
    moveLayer: (id: string, beforeId?: string) => {
      record("moveLayer", id, beforeId ?? null);
      const at = indexOf(id);
      if (at < 0) return;
      const [layer] = layers.splice(at, 1);
      insert(layer, beforeId);
    },
    setPaintProperty: (id: string, name: string, value: unknown) => {
      record("setPaintProperty", id, name, value);
      const layer = layers[indexOf(id)];
      if (layer) assignOrDelete(layer.paint, name, value);
    },
    setLayoutProperty: (id: string, name: string, value: unknown) => {
      record("setLayoutProperty", id, name, value);
      const layer = layers[indexOf(id)];
      if (!layer) return;
      if (name === "visibility") layer.visibility = String(value);
      else assignOrDelete(layer.layout, name, value);
    },
    setFilter: (id: string, filter: unknown) => {
      record("setFilter", id, filter);
      const layer = layers[indexOf(id)];
      if (!layer) return;
      if (filter === null || filter === undefined) delete layer.filter;
      else layer.filter = filter;
    },
  };
  // `Map.style` の足す口は検査を外す引数を受けるだけで、`Map` の足す口と同じものを載せる。代役は描かないので、描き直しの合図は何もしない。
  const map = Object.assign(operations, {
    style: {
      addSource: (id: string, spec: unknown) => operations.addSource(id, spec),
      addLayer: (spec: Parameters<typeof operations.addLayer>[0], beforeId: string | undefined) =>
        operations.addLayer(spec, beforeId),
    },
    _update: () => {},
    // 代役の足す口は宣言を検査せず投げないので、誤りの出来事は起きない。
    fire: () => {},
  });
  // 一度描けた地図として始まる。
  markBaseMapLoaded(map as unknown as MapLibreMap);

  const handle: RecordingMap = {
    trace,
    layerOrder: () => layers.map((layer) => layer.id),
    layer: (id: string) => layers[indexOf(id)],
    sources: () => [...sources.keys()],
    sourceSpec: (sourceId) => sources.get(sourceId),
    sourceContent: (sourceId) => content.get(sourceId),
    dropEverything: () => {
      layers = [];
      sources = new Map();
      sourceHandles = new Map();
      content.clear();
    },
    loadStyle: (next) => {
      styleLoading = next === undefined;
      layers = fromStyle(next ?? []);
    },
  };

  return { map, handle };
}
