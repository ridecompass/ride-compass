"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type * as maplibregl from "maplibre-gl";
import type { ErrorEvent as MapLibreErrorEvent, Map as MapLibreMap } from "maplibre-gl";

import type { Coordinates } from "@/types/route";
import { createBaseMap, whenBaseMapSettled } from "@/components/BaseMap/baseMap";
import { hasBaseMapStyle } from "@/components/BaseMap/baseMapStage";
import { BASEMAP_STYLE_URL } from "@/components/BaseMap/basemapStyle";
import { basemapRoadWidthExpression, type BasemapRoadWidth } from "@/features/map/layers/basemapRoadWidth";
import { deliveredBasemapLayers, reloadStyle } from "@/features/map/layers/mapStyleOps";
import { registerJmaTileProtocol } from "@/features/map/layers/jmaTileProtocol";
import type { MapLook, MapViewport } from "@/features/map/view/mapLook";
import { lensMapLayerId, type LayerDataStatusByLayer, type MapLayerDescriptor } from "@/features/map/layers/mapLayers";
import { buildLayerDataSources } from "@/features/map/MapView/layerDataSources";
import { useLayerDataStatus } from "@/features/map/MapView/useLayerDataStatus";
import { bindErroredTileRetry } from "@/features/map/MapView/erroredTileRetry";
import { lensSourceId } from "@/features/map/scene/groups/axisLines";
import { ROAD_LINE_SOURCE_ID } from "@/features/map/scene/groups/roadLines";
import { refreshTimeFramesIfStale } from "@/features/map/useTimeFrames";
import { debugLog } from "@/lib/debugLog";
import { bindRideMetrics } from "@/lib/rideMetrics";
import { roundToDigits } from "@/lib/numberFormat";

/** 地図を作るときの倍率（出発地点の周りの道が見分けられる）。作ったあとはアプリから倍率を変えない。 */
const INITIAL_ZOOM = 13;

interface MapLifecycleOptions {
  /** 地図を作るときの中心。作ったあとは読まない。 */
  initialCenter: Coordinates;
  /** 地図を作った直後に、押す操作を結ぶ。返した関数で外す。 */
  bindInteractions: (map: MapLibreMap) => () => void;
  /** いまの見え方。表示ON/OFFと、範囲・取得状態の知らせ先をイベントの瞬間に読む。同じ関数を渡し続ける。 */
  getLook: () => MapLook;
  /** レイヤーカタログ。取得状態を算出するレイヤーの母集団。 */
  layers: readonly MapLayerDescriptor[];
  /** 「地図を描き直す」を押した回数。増えるとスタイルを取り直す。 */
  refreshToken: number;
  /** スタイルを取り直した後、いまの宣言を空から当て直す。 */
  redraw: (map: MapLibreMap) => void;
  /** 背景の地図を読み込んだら、その道を描く太さの式を知らせる（縞・帯と詳細設定の道路の段の線を道の幅に合わせる）。同じ関数を渡し続ける。 */
  onBasemapRoadWidth: (width: BasemapRoadWidth) => void;
}

/**
 * 地図を作り、生涯のイベント（読み込み・失敗・動かした範囲・向き・ソースの取得）を状態と知らせ先へつなぐ。レイヤーごとの
 * 取得状態は`recomputeLayerDataStatus`でも数え直せる。地図の上に
 * 載せるもののeffect（印・小窓）は地図ができてから走るよう、このフックより後に呼ぶ。
 */
export function useMapLifecycle(
  containerRef: RefObject<HTMLDivElement | null>,
  mapRef: RefObject<MapLibreMap | null>,
  { initialCenter, bindInteractions, getLook, layers, refreshToken, redraw, onBasemapRoadWidth }: MapLifecycleOptions,
) {
  // 方位磁針の針とダイヤルが指す地図の向き。
  const [mapBearing, setMapBearing] = useState(0);
  // スタイルが取れないとMapLibreは"load"ではなく"error"だけを出し、地図は白紙のまま止まる。そのとき案内を出す。
  const [styleLoadFailed, setStyleLoadFailed] = useState(false);
  // 最初のタイルが揃うまでの白紙を覆う。
  const [initialTilesLoading, setInitialTilesLoading] = useState(true);
  const layerDataSources = useMemo(() => buildLayerDataSources(layers), [layers]);
  const getVisibility = useCallback(() => {
    const look = getLook();
    // レンズの層は表示の切り替えの鍵を持たず、塗っている間だけ出る。
    return look.surroundingsShown && typeof look.lensTileUrl === "string"
      ? { ...look.layerVisibility, [lensMapLayerId(look.lens)]: true }
      : look.layerVisibility;
  }, [getLook]);
  const onChange = useCallback(
    (status: LayerDataStatusByLayer) => getLook().onLayerDataStatusChange(status),
    [getLook],
  );
  const layerDataStatus = useLayerDataStatus({ mapRef, layerDataSources, getVisibility, onChange });
  // 地図の出来事は初期化のeffectで一度だけ結ぶので、いまのレイヤーカタログで数える関数をここから読む（カタログは画面の設定が
  // 届くと道の層が増える）。
  const layerDataStatusRef = useRef(layerDataStatus);
  useEffect(() => {
    layerDataStatusRef.current = layerDataStatus;
  });

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    // Mapを作る前に要る（スタイルの適用でタイル要求が始まる）。
    registerJmaTileProtocol();

    // 片付けた後に"idle"が届いても状態を書かない。
    let cancelled = false;

    const center: [number, number] = [initialCenter.longitude, initialCenter.latitude];
    const map = createBaseMap({ container: containerRef.current, center, zoom: INITIAL_ZOOM });
    mapRef.current = map;
    debugLog("map:lifecycle", "初期化", { center, zoom: INITIAL_ZOOM });

    // MapLibreの内蔵の追従は、デバッグログの流入とレイアウトの変化が重なると通知を取りこぼし、地図が幅の一部に
    // しか描かれなくなる。コンテナの大きさが変わったら明示的にresizeする。
    const resizeObserver = new ResizeObserver(() => {
      mapRef.current?.resize();
    });
    resizeObserver.observe(containerRef.current);
    const unbindInteractions = bindInteractions(map);
    const unbindRideMetrics = bindRideMetrics(map);
    const unbindErroredTileRetry = bindErroredTileRetry(map);

    // "load"は載っているすべてのタイルが揃った最初の描画で来る。アプリのソースは"load"の後に足す
    // （runWhenStyleReady）ので、この時点で描けているのは基礎地図だけ——読み込み中の札はここで外す。"idle"は
    // アプリのソースの取得まで待つので、遅い外部データが1つあると描けた地図に札が残り続ける。
    whenBaseMapSettled(map, (failed) => {
      setStyleLoadFailed(failed);
      setInitialTilesLoading(false);
      if (failed) return;
      debugLog("map:lifecycle", "load（スタイル読み込み完了）");
      reportBasemapRoadWidth(map, onBasemapRoadWidth);
    });
    function handleMapError(e: MapLibreErrorEvent) {
      const sourceId = (e as unknown as { sourceId?: string }).sourceId;
      // 有効なスタイルが無いときの失敗は致命的（地図が白紙のまま）。それ以外の大半はタイル1枚の一過性の
      // 失敗で、次の取得で直るため警告にとどめる。取り直しの失敗は、取り直しの側（reloadStyleのonFailed）が出す。
      const isFatal = !hasBaseMapStyle(map);
      debugLog("map:error", e.error?.message ?? "unknown error", { sourceId }, isFatal ? "error" : "warn");
      if (sourceId) layerDataStatusRef.current.markSourceErrored(sourceId);
      // 路面タイルとレンズのタイルが古い印で断られたら、コマの一覧を読み直す（新しい印でタイルのURLが変わり、取り直す）。
      if (sourceId === ROAD_LINE_SOURCE_ID || sourceId === lensSourceId(getLook().lens))
        refreshTimeFramesIfStale((e.error as { status?: number } | undefined)?.status);
    }
    function handleFirstIdle() {
      if (cancelled) return;
      layerDataStatusRef.current.recompute();
      // 一度も動かさなくても、初期位置の範囲を取りに行けるよう伝える。
      reportViewport();
    }
    function handleTrackedSourceDataLoading(e: maplibregl.MapSourceDataEvent) {
      layerDataStatusRef.current.clearSourceLoading(e.sourceId);
    }
    function handleTrackedSourceData(e: maplibregl.MapSourceDataEvent) {
      layerDataStatusRef.current.notifySourceData(e.sourceId);
    }
    // 見えている範囲だけを取りに行くレイヤーへ、今の範囲を渡す（間引きは受け取る側）。
    function reportViewport() {
      getLook().onViewportChange(viewportOf(map));
    }
    function handleMoveEnd() {
      const bounds = map.getBounds();
      debugLog("map:viewport", "moveend", {
        zoom: roundToDigits(map.getZoom(), 2),
        bounds: bounds
          ? [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()].map((n) => roundToDigits(n, 4))
          : null,
      });
      layerDataStatusRef.current.settleViewport();
      reportViewport();
    }
    // ズームの終わりは後に"moveend"が続くのでそちらで受ける。動いている最中のresizeはmoveendを出さず"resize"だけを
    // 出すので、ここで受ける。範囲を渡さないと、広がった所が塗られない。
    function handleResize() {
      debugLog("map:viewport", "resize", { zoom: roundToDigits(map.getZoom(), 2) });
      layerDataStatusRef.current.settleViewport();
      reportViewport();
    }
    // 地図が落ち着いたら、0件かまで数え直す（取得失敗の印は外さない。`useLayerDataStatus.ts: settleViewport`）。
    function handleIdleRecompute() {
      layerDataStatusRef.current.recompute();
    }
    function handleRotate() {
      setMapBearing(map.getBearing());
    }

    map.on("error", handleMapError);
    map.on("moveend", handleMoveEnd);
    map.on("resize", handleResize);
    map.on("sourcedataloading", handleTrackedSourceDataLoading);
    map.on("sourcedata", handleTrackedSourceData);
    map.on("idle", handleIdleRecompute);
    map.on("rotate", handleRotate);
    map.once("idle", handleFirstIdle);

    return () => {
      cancelled = true;
      resizeObserver.disconnect();
      unbindInteractions();
      unbindRideMetrics();
      unbindErroredTileRetry();
      map.off("error", handleMapError);
      map.off("moveend", handleMoveEnd);
      map.off("resize", handleResize);
      map.off("sourcedataloading", handleTrackedSourceDataLoading);
      map.off("sourcedata", handleTrackedSourceData);
      map.off("idle", handleIdleRecompute);
      map.off("rotate", handleRotate);
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 「地図を描き直す」: スタイルを取り直し、消えたレイヤーをいまの宣言から当て直す（押した人の地図だけ）。
  useEffect(() => {
    const map = mapRef.current;
    if (!map || refreshToken === 0) return;
    // クエリでスタイルURLを変えることで、ブラウザのHTTPキャッシュではなく取り直しにする。
    reloadStyle(map, `${BASEMAP_STYLE_URL}?t=${Date.now()}`, {
      onLoaded: () => {
        setStyleLoadFailed(false);
        reportBasemapRoadWidth(map, onBasemapRoadWidth);
        redraw(map);
      },
      onFailed: () => {
        setStyleLoadFailed(true);
      },
    });
  }, [mapRef, refreshToken, redraw, onBasemapRoadWidth]);

  return { mapBearing, styleLoadFailed, initialTilesLoading, recomputeLayerDataStatus: layerDataStatus.recompute };
}

/** 配信元の背景の地図（道の線の層をまとめる前の形）から道の太さの式を作って知らせる。作れなければ（背景の地図の書き方が変わった）、知らせずにログへ残す。 */
function reportBasemapRoadWidth(map: MapLibreMap, onBasemapRoadWidth: (width: BasemapRoadWidth) => void): void {
  const layers = deliveredBasemapLayers(map);
  try {
    // 読めない背景の地図は、描くたびでなく読み込んだときに知らせる。
    basemapRoadWidthExpression(layers);
    onBasemapRoadWidth((shape) => basemapRoadWidthExpression(layers, shape));
  } catch (error) {
    debugLog("map:error", "背景の地図の道の太さを読めない", { message: String(error) }, "error");
  }
}

/** 地図が今見ている範囲。 */
function viewportOf(map: MapLibreMap): MapViewport {
  const bounds = map.getBounds();
  return {
    west: bounds.getWest(),
    south: bounds.getSouth(),
    east: bounds.getEast(),
    north: bounds.getNorth(),
    zoom: map.getZoom(),
    bearing: map.getBearing(),
  };
}
