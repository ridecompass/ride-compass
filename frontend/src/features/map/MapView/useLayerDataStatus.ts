// レイヤーごとのデータ取得状態（loading/empty/error）の算出と追跡。
import { useCallback, useMemo, useRef, type RefObject } from "react";
import type { LayerDataStatusByLayer, MapLayerId } from "@/features/map/layers/mapLayers";

export interface LayerDataSourceEntry {
  key: MapLayerId;
  sourceId: string;
  sourceLayer?: string;
}

// computeLayerDataStatusが必要とするMapインスタンスの最小限の形（構造的部分型のため、
// 実際のMapLibreMapをそのまま渡せる）。
interface DataStatusMapLike {
  getSource(id: string): unknown;
  isSourceLoaded(id: string): boolean;
  style: { tileManagers: Record<string, TileManagerLike | undefined> };
}

// MapLibre 6.11 の文書に無い値（`querySourceFeatures`が読むのと同じ、描くタイルとその地物の索引）。形は MapLibre の型定義と照らされる。
interface TileManagerLike {
  getRenderableIds(): string[];
  getTileByID(id: string):
    | {
        latestFeatureIndex?: {
          rawTileData?: unknown;
          loadVTLayers(): Record<string, { length: number } | undefined>;
        } | null;
      }
    | undefined;
}

// 描くタイルのどれかに source-layer の地物が1つでもあるか。`querySourceFeatures`と同じタイルを見るが、地物をほどかずに
// 層の見出しの件数だけを読み、1つ見つけたら止める（`querySourceFeatures`は全タイルの地物を主スレッドでほどき、
// 道のタイルでは地図が止まるたびに重い）。
function sourceLayerHasFeatures(map: DataStatusMapLike, sourceId: string, sourceLayer: string): boolean {
  const tileManager = map.style.tileManagers[sourceId];
  if (!tileManager) return false;
  return tileManager.getRenderableIds().some((id) => {
    const featureIndex = tileManager.getTileByID(id)?.latestFeatureIndex;
    return !!featureIndex?.rawTileData && (featureIndex.loadVTLayers()[sourceLayer]?.length ?? 0) > 0;
  });
}

// 表示ON中のレイヤーだけを対象に、(source, source-layer)ごとの現在状態から
// loading/empty/errorを判定する純粋関数。判定順序: エラー中 > 未読込(loading) > 読込済みだが0件(empty)。
// 正常時（既知件数のデータが描画できている状態）はキー自体を持たない。
// 0件かは`countFeatures`のときだけ数えて`emptyBySourceLayer`へ書き、そうでないときは前に数えた値を使う。
// sourcedataはタイル1枚ごとに来るので、そのたびに数えると地図をずらす・項目を切り替えるたびに数える回数が増える。
function computeLayerDataStatus(
  map: DataStatusMapLike,
  erroredSourceIds: ReadonlySet<string>,
  visibility: Partial<Record<MapLayerId, boolean>>,
  layerDataSources: readonly LayerDataSourceEntry[],
  emptyBySourceLayer: Map<string, boolean>,
  countFeatures: boolean,
): LayerDataStatusByLayer {
  const status: LayerDataStatusByLayer = {};
  // 複数レイヤーが同じ(sourceId, sourceLayer)を共有するので、数えるのはこの1回の呼び出しの中で1組につき1回にする。
  const counted = new Set<string>();
  for (const { key, sourceId, sourceLayer } of layerDataSources) {
    if (!visibility[key]) continue;
    if (!map.getSource(sourceId)) continue;
    if (erroredSourceIds.has(sourceId)) {
      status[key] = "error";
      continue;
    }
    if (!map.isSourceLoaded(sourceId)) {
      status[key] = "loading";
      continue;
    }
    if (!sourceLayer) continue;
    const cacheKey = `${sourceId} ${sourceLayer}`;
    if (countFeatures && !counted.has(cacheKey)) {
      emptyBySourceLayer.set(cacheKey, !sourceLayerHasFeatures(map, sourceId, sourceLayer));
      counted.add(cacheKey);
    }
    if (emptyBySourceLayer.get(cacheKey)) status[key] = "empty";
  }
  return status;
}

function layerDataStatusEqual(a: LayerDataStatusByLayer, b: LayerDataStatusByLayer): boolean {
  const aKeys = Object.keys(a) as MapLayerId[];
  const bKeys = Object.keys(b) as MapLayerId[];
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => a[key] === b[key]);
}

// 取得失敗の印は次の取得の始まり（sourcedataloading）で外すが、タイルがキャッシュ済みの所へ動くと取得が始まらず、印が残り続ける。
// そこで地図が動き終えたとき（moveend/resize）に、保留中の取得が無いsourceの印を外す。"idle"からは呼ばない——MapLibreの
// isSourceLoaded()は、失敗したまま取り直していないタイルも決着に数えてtrueを返すので、範囲の変わらない"idle"で外すと、続いている
// 障害の「取得失敗」が「データなし」に化ける。
function clearStaleTrackedSourceErrors(map: DataStatusMapLike, erroredSourceIds: Set<string>): boolean {
  let changed = false;
  for (const sourceId of erroredSourceIds) {
    // 宣言から外れて地図から消えたソース（塗るのをやめたレンズのタイル）は、読み込みを問わず印を外す（消えたソースを問うと、
    // 地図は誤りの出来事を出す）。
    if (!map.getSource(sourceId) || map.isSourceLoaded(sourceId)) {
      erroredSourceIds.delete(sourceId);
      changed = true;
    }
  }
  return changed;
}

interface UseLayerDataStatusArgs {
  mapRef: RefObject<DataStatusMapLike | null>;
  layerDataSources: readonly LayerDataSourceEntry[];
  /** 現在の表示ON/OFFフラグを都度読む（refを直接渡さず、呼び出し側で安定した関数として
   * 包む）。 */
  getVisibility: () => Partial<Record<MapLayerId, boolean>>;
  /** 状態が変わったときだけ呼ぶ（安定した関数で渡す）。 */
  onChange: (status: LayerDataStatusByLayer) => void;
}

// 地図のイベントの登録は呼び出し元が持ち、各イベントの受け手の中でこのフックが返す関数を呼ぶ。
export function useLayerDataStatus({ mapRef, layerDataSources, getVisibility, onChange }: UseLayerDataStatusArgs) {
  const erroredSourceIdsRef = useRef<Set<string>>(new Set());
  const lastStatusRef = useRef<LayerDataStatusByLayer>({});
  const emptyBySourceLayerRef = useRef(new Map<string, boolean>());
  const trackedSourceIds = useMemo(() => new Set(layerDataSources.map((entry) => entry.sourceId)), [layerDataSources]);

  // 値が変わらなければonChangeを呼ばない（呼び出し元の再描画を起こさない）。
  const update = useCallback(
    (countFeatures: boolean) => {
      const map = mapRef.current;
      if (!map) return;
      const status = computeLayerDataStatus(
        map,
        erroredSourceIdsRef.current,
        getVisibility(),
        layerDataSources,
        emptyBySourceLayerRef.current,
        countFeatures,
      );
      if (layerDataStatusEqual(status, lastStatusRef.current)) return;
      lastStatusRef.current = status;
      onChange(status);
    },
    [mapRef, getVisibility, onChange, layerDataSources],
  );

  // 地物を数え直して判定する（地図が落ち着いたとき・表示を切り替えたとき用）。タイルが届くたびの下の3つは数えず、
  // 取得中・取得失敗だけを今の状態で出し、0件かは前に数えた値のまま。
  const recompute = useCallback(() => update(true), [update]);

  // 'error'イベント用。追跡対象外のsourceId（ルート系・ハロー等）は無視する。
  const markSourceErrored = useCallback(
    (sourceId: string) => {
      if (!trackedSourceIds.has(sourceId)) return;
      erroredSourceIdsRef.current.add(sourceId);
      update(false);
    },
    [trackedSourceIds, update],
  );

  // 'sourcedataloading'（新しい取得サイクルの開始）用。直前のエラー状態をクリアする。
  const clearSourceLoading = useCallback(
    (sourceId: string) => {
      if (!trackedSourceIds.has(sourceId)) return;
      erroredSourceIdsRef.current.delete(sourceId);
      update(false);
    },
    [trackedSourceIds, update],
  );

  // 'sourcedata'（取得の進行・完了）用。
  const notifySourceData = useCallback(
    (sourceId: string) => {
      if (!trackedSourceIds.has(sourceId)) return;
      update(false);
    },
    [trackedSourceIds, update],
  );

  // moveend/resize用（"idle"から呼ばない理由は`clearStaleTrackedSourceErrors`）。
  const settleViewport = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    if (clearStaleTrackedSourceErrors(map, erroredSourceIdsRef.current)) recompute();
  }, [mapRef, recompute]);

  return { recompute, markSourceErrored, clearSourceLoading, notifySourceData, settleViewport };
}
