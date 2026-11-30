import type { Map as MapLibreMap, MapGeoJSONFeature, MapMouseEvent, MapTouchEvent, Subscription } from "maplibre-gl";

import type {
  Coordinates,
  PlaceCandidate,
  RoadMapLayerView,
  RouteSegmentDetail,
  SelectedRouteSegment,
} from "@/types/route";
import { segmentPath } from "@/lib/routeDistance";
import { fetchRoadsAt, ROAD_TILE_MAX_ZOOM, ROAD_TILE_MIN_ZOOM } from "@/features/map/regionApi";
import { tileContainingLonLat } from "@/features/map/layers/dynamicWayValues";
import type { MapScene } from "@/features/map/scene/mapScene";
import {
  ROUTE_HIT_TARGET_CANDIDATE,
  ROUTE_HIT_TARGET_SEGMENT,
  ROUTE_HIT_TARGET_SPLICE_BAND,
} from "@/features/map/scene/groups/routes";
import { ROUTE_SEGMENT_INDEX_PROPERTY } from "@/features/map/scene/groups/routeSources";
import { POINT_HIT_TARGET } from "@/features/map/scene/groups/points";
import { FEATURE_KEY_PROPERTY, ROAD_LINE_SOURCE_ID, shownRoadTrackOf } from "@/features/map/scene/groups/roadLines";
import { ROAD_TILE_SOURCE_LAYER } from "@/features/map/scene/sceneInputs";
import { featureKeyRange, featureKeysOverlap, roadFeatureKey } from "@/features/map/MapView/roadFacts";
import type { MapLook } from "@/features/map/view/mapLook";
import { distinctFacilities, facilityOf } from "@/components/MapPopup/facilityRows";
import type { MapPopupControls } from "@/features/map/MapView/useMapPopups";
import { pointMembers } from "@/lib/mapDisplay/pointLayers";
import { projectOnEdge, type EdgeProjection } from "@/lib/localPlane";
import { groundMetersPerPixel } from "@/lib/mapScale";
import { MapGestures, type MapGestureAction } from "@/features/map/MapView/mapGestures";
import { namedSpotOf, openableFeatureAmong, pointsAmong, type MapTapMode } from "@/features/map/MapView/mapTapHits";

/** 押した所から道を拾う幅（画素）。指の幅ほどずれても、その道を押したとみなす。 */
const ROAD_REACH_PX = 20;

/**
 * 地点`lngLat`から指の幅（`ROAD_REACH_PX`を地点の緯度と今の倍率で地面の m に直したもの）以内の道（近い順）と、問うたタイル。
 * 道のタイルの無い引いた縮尺では問わずにnull。取れなければ投げる（内訳は`requestApi`が記録する）。
 */
export async function fetchRoadsNear(map: MapLibreMap, lngLat: readonly [number, number]) {
  if (map.getZoom() < ROAD_TILE_MIN_ZOOM) return null;
  const tile = tileContainingLonLat(lngLat[0], lngLat[1], map.getZoom(), ROAD_TILE_MIN_ZOOM, ROAD_TILE_MAX_ZOOM);
  const reachM = ROAD_REACH_PX * groundMetersPerPixel(lngLat[1], map.getZoom());
  return { roads: await fetchRoadsAt(lngLat, tile.z, reachM), tile };
}

/** 押した瞬間に読む、いまの画面の状態と知らせ先。 */
export interface MapTapState {
  scene: MapScene;
  look: MapLook;
  roadLayers: readonly RoadMapLayerView[];
  interactiveLayerIds: readonly string[];
  tapMode: MapTapMode;
  /** 走行中のロックの間か。ロックの間は押しても何もしない（雨粒を押しと取らない）。 */
  tapsLocked: boolean;
  onPointPlace: (coordinates: Coordinates, spot: PlaceCandidate | null) => void;
  onRouteSegmentSelect: (selection: SelectedRouteSegment | null) => void;
  /** 選んでいる候補。押した区間は、この候補の同じ番号の区間。 */
  selectedRoute: { readonly segments: readonly RouteSegmentDetail[] } | null;
  /** 点の位置を、選んでいるルートに当てたルートの上の位置。ルートを選んでいない・ルートの形が無ければnull。 */
  sidePointAlong: (lngLat: readonly [number, number]) => { km: number; offsetM: number } | null;
  onSpliceStretchSelect: (index: number) => void;
  onRouteSelect: (routeId: string) => void;
}

// 区間の当たり判定は見た目の線より広いため、区間の小窓を置く点を区間の線上の最寄りの点へ寄せる。区間の距離なら
// 押した地点の緯度で平面へ落とした近似で足りる。
function nearestPointOnLineString(
  coordinates: readonly (readonly [number, number])[],
  point: readonly [number, number],
): [number, number] {
  let best: EdgeProjection | null = null;
  for (let i = 0; i < coordinates.length - 1; i++) {
    const projected = projectOnEdge(point, coordinates[i], coordinates[i + 1]);
    if (best === null || projected.offsetM < best.offsetM) best = projected;
  }
  if (best !== null) return best.point;
  const [lng, lat] = coordinates[0] ?? point;
  return [lng, lat];
}

/** 押した所（緯度経度と、地図の左上からの画素）。マウスの出来事も指の出来事も持つ。 */
type PointedAt = Pick<MapMouseEvent, "lngLat" | "point">;

/** 何も無い所のタップを受けるまで待つ時間（ms）。この間に利用者の操作で地図が動き出したら（MapLibre のダブルタップ・ダブルクリックの
 * 拡大）、受けない。MapLibre がダブルタップとみなす間（タップを数える部品の`MAX_TAP_INTERVAL`。公開の設定ではない）と同じ長さ。 */
export const TAP_CONFIRM_MS = 500;

/** 地図を押す・なぞる操作を結ぶ。状態は押した瞬間に`current`から読む。外すときは返した関数を呼ぶ。
 *
 * 地図に触れた操作がタップか長押しか地図を動かす操作かは`features/map/MapView/mapGestures.ts: MapGestures`が決め、ここは地図の
 * 出来事をそこへ渡し、決まった操作を開く手続きへ渡す。渡す出来事は MapLibre の型が約束するもの（`touchstart`・`touchmove`・
 * `touchend`・`touchcancel`と、その`TouchEvent.touches`・`mousedown`・`click`・`contextmenu`・`movestart`・`moveend`
 * と、利用者の操作かを示す`originalEvent`）。 */
export function bindMapTaps(map: MapLibreMap, latest: { readonly current: MapTapState }, popups: MapPopupControls) {
  const gestures = new MapGestures();
  /** 受けるのを待っている何も無い所のタップ。 */
  const waitingTaps = new Set<ReturnType<typeof setTimeout>>();
  function cancelWaitingTaps() {
    for (const timer of waitingTaps) clearTimeout(timer);
    waitingTaps.clear();
  }

  // 部品が返したことをする。タップですることは押した瞬間に決める。
  function act(action: MapGestureAction | null, e: PointedAt, tap?: () => void) {
    if (action === null || latest.current.tapsLocked) return;
    if (action === "longPress") {
      handleLongPress(e);
    } else if (action === "tap") {
      handleTap(tap);
    } else {
      const timer = setTimeout(() => {
        waitingTaps.delete(timer);
        handleTap(tap);
      }, TAP_CONFIRM_MS);
      waitingTaps.add(timer);
    }
  }

  // 渡す地図の出来事は、MapLibre の型が約束するものだけ。指の数は元の出来事の`touches`から数える（MapLibre の`points`は、`touchend`
  // では離した指を数える）。
  const touch = (type: "touchstart" | "touchmove" | "touchend" | "touchcancel") => (e: MapTouchEvent) =>
    act(gestures.handle({ type, at: e.point, fingers: e.originalEvent.touches.length }), e);
  const subscriptions: Subscription[] = [
    map.on("touchstart", touch("touchstart")),
    map.on("touchmove", touch("touchmove")),
    map.on("touchend", touch("touchend")),
    map.on("touchcancel", touch("touchcancel")),
    map.on("mousedown", (e) => act(gestures.handle({ type: "mousedown", at: e.point }), e)),
    map.on("click", (e) => {
      // ロックの間は何もしないので、押した所の地物を引かない。
      const tap = latest.current.tapsLocked ? null : tapAt(e);
      act(gestures.handle({ type: "click", hitsTarget: tap?.hitsTarget ?? false }), e, tap?.run);
    }),
    map.on("contextmenu", (e) => act(gestures.handle({ type: "contextmenu" }), e)),
    map.on("movestart", (e) => {
      const byUser = e.originalEvent !== undefined;
      if (byUser) cancelWaitingTaps();
      gestures.handle({ type: "movestart", byUser });
    }),
    map.on("moveend", () => gestures.handle({ type: "moveend" })),
  ];

  // 長押しは、開く意味の間だけ受け、上に点や区間が描かれていても押した所に近い道を開く（どこにでも点が描かれる所で、道を
  // 開けなくならないように）。
  function handleLongPress(e: PointedAt) {
    if (latest.current.tapMode !== "open") return;
    roadAsk += 1;
    popups.close();
    void openRoadAt(e);
  }

  /** その位置にある、押せるレイヤー（いま地図に載っているもの）の地物。 */
  function interactiveFeaturesAt(point: MapMouseEvent["point"]) {
    const layers = latest.current.interactiveLayerIds.filter((id) => map.getLayer(id));
    return layers.length === 0 ? [] : map.queryRenderedFeatures(point, { layers });
  }

  function openableAt(features: readonly MapGeoJSONFeature[]) {
    return openableFeatureAmong(latest.current.scene, latest.current.tapMode, features);
  }

  // 地点の意味の間は、地物を開かずに、押した所へ選んでいる地点を置く（道の上を目的地にしたいこともある）。名前のある
  // 点（店など）の上なら、その点の位置へ、その点の候補として置く。ほかの意味の間は、その意味が開ける地物だけを開き、
  // 開ける物の無い所を押すと小窓を閉じる。
  /** タップですることと、それが押せる物（地点の意味の間は名前のある点、ほかの間は開ける地物）に当たったか。 */
  function tapAt(e: PointedAt): { hitsTarget: boolean; run: () => void } {
    const features = interactiveFeaturesAt(e.point);
    if (latest.current.tapMode === "points") {
      const spot = features.map(namedSpotOf).find((found) => found !== null) ?? null;
      const at = spot ?? { latitude: e.lngLat.lat, longitude: e.lngLat.lng };
      return {
        hitsTarget: spot !== null,
        run: () => latest.current.onPointPlace({ latitude: at.latitude, longitude: at.longitude }, spot),
      };
    }
    const hit = openableAt(features);
    return { hitsTarget: hit !== null, run: () => (hit === null ? popups.close() : openHit(hit, e, features)) };
  }

  function handleTap(tap: (() => void) | undefined) {
    if (latest.current.tapsLocked) return;
    // 近い道を問うている間に押し直したら、その答えは捨てる（後から開くと、押し直した物の小窓を上書きする）。
    roadAsk += 1;
    tap?.();
  }

  function openHit(
    hit: { feature: MapGeoJSONFeature; target: string },
    e: PointedAt,
    features: readonly MapGeoJSONFeature[],
  ) {
    const open = OPEN_BY_HIT_TARGET.get(hit.target);
    if (open === undefined) throw new Error(`押せる対象 ${hit.target} を開く手続きが無い`);
    open(hit.feature, e, features);
  }

  // 押した所に描かれている点を、束ねた点の中まで全部並べる（重なった点は、上の1つだけでなく中が分かるように）。点の
  // 位置は押した所でなく点そのもの（外の地図で探す位置。押した所は絵の端のことがある）。小窓は押した代表点の位置へ出す。
  function openPoint(_feature: MapGeoJSONFeature, _e: PointedAt, features: readonly MapGeoJSONFeature[]) {
    const points = pointsAmong(features);
    if (points.length === 0) return;
    const found = points.flatMap(({ layer, feature, at: pointAt }) =>
      pointMembers(layer, feature.properties, pointAt).map((member) => ({
        at: member.at,
        facility: facilityOf(layer, feature.properties, member, latest.current.sidePointAlong(member.at)),
      })),
    );
    popups.openPoint(
      points[0].at,
      distinctFacilities(found.map(({ facility }) => facility)),
      found.map(({ at }) => at),
    );
  }

  /** 何度目の押しか。近い道の答えが、それを問うた押しのものかを見分ける。 */
  let roadAsk = 0;

  // 押した所に近い道を backend に問い、近い順の先頭の道の小窓を開く。
  async function openRoadAt(e: PointedAt) {
    const ask = roadAsk;
    const lngLat: [number, number] = [e.lngLat.lng, e.lngLat.lat];
    // 押すたびの補助の操作なので、取れなければ道が無いのと同じに閉じる。
    const near = await fetchRoadsNear(map, lngLat).catch(() => null);
    const road = near?.roads[0] ?? null;
    if (ask !== roadAsk || near === null || road === null) return;
    const { tile } = near;
    const { look, roadLayers } = latest.current;
    const featureKey = roadFeatureKey(road.properties);
    const range = featureKey === null ? null : featureKeyRange(featureKey);
    // 道の層の値は、地図が塗っているタイルの地物のうち、押した線と同じ道の重なる区間の地物から読む（地図の線の色と同じ値）。
    // タイルの地物は層の値の同じ続いた区間をつないだもので、押した線と鍵の範囲が一致するとは限らない。
    const wayPrefix = range === null ? null : `${range.way}-`;
    const baked =
      featureKey === null || wayPrefix === null
        ? undefined
        : map
            .querySourceFeatures(ROAD_LINE_SOURCE_ID, {
              sourceLayer: ROAD_TILE_SOURCE_LAYER,
              filter: ["==", ["slice", ["to-string", ["get", FEATURE_KEY_PROPERTY]], 0, wayPrefix.length], wayPrefix],
            })
            .find((feature) => featureKeysOverlap(String(feature.properties[FEATURE_KEY_PROPERTY]), featureKey));
    popups.openRoad({
      track: baked === undefined ? null : shownRoadTrackOf(baked.properties, roadLayers, look.layerVisibility),
      lngLat,
      shape: road.shape,
      properties: road.properties,
      tile,
    });
  }

  // 乗り換えられる区間の帯を押したら、その区間の道を選ぶ（選ぶ操作の中心を地図へ置く）。
  function openSpliceStretch(feature: MapGeoJSONFeature) {
    const index = feature.properties.index;
    if (typeof index !== "number") return;
    popups.close();
    latest.current.onSpliceStretchSelect(index);
  }

  // 押した区間は、選んでいる候補の同じ番号の区間（地図の区間の線は番号と塗る値だけを持つ）。
  function openRouteSegment(feature: MapGeoJSONFeature, e: PointedAt) {
    const index = feature.properties[ROUTE_SEGMENT_INDEX_PROPERTY];
    const segment = typeof index === "number" ? latest.current.selectedRoute?.segments[index] : undefined;
    if (segment === undefined) return;
    const [snappedLng, snappedLat] = nearestPointOnLineString(segmentPath(segment), [e.lngLat.lng, e.lngLat.lat]);
    latest.current.onRouteSegmentSelect({ segment, latitude: snappedLat, longitude: snappedLng });
  }

  function openRouteCandidate(feature: MapGeoJSONFeature) {
    const routeId = feature.properties.routeId;
    if (typeof routeId !== "string") return;
    popups.close();
    latest.current.onRouteSelect(routeId);
  }

  /** scene の当たり判定の対象ごとの、押した地物を開く手続き。 */
  const OPEN_BY_HIT_TARGET = new Map<
    string,
    (feature: MapGeoJSONFeature, e: PointedAt, features: readonly MapGeoJSONFeature[]) => void
  >([
    [ROUTE_HIT_TARGET_SPLICE_BAND, openSpliceStretch],
    [ROUTE_HIT_TARGET_SEGMENT, openRouteSegment],
    [ROUTE_HIT_TARGET_CANDIDATE, openRouteCandidate],
    [POINT_HIT_TARGET, openPoint],
  ]);

  function handleMouseMove(e: MapMouseEvent) {
    if (latest.current.tapMode === "points") {
      map.getCanvas().style.cursor = "crosshair";
      return;
    }
    const hit = openableAt(interactiveFeaturesAt(e.point));
    map.getCanvas().style.cursor = hit !== null ? "pointer" : "";
  }

  subscriptions.push(map.on("mousemove", handleMouseMove));
  return () => {
    cancelWaitingTaps();
    for (const subscription of subscriptions) subscription.unsubscribe();
  };
}
