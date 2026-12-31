import { BAND_HIT_TARGET, BAND_NUMBER_PROPERTY } from "@/features/map/scene/groups/bands";
import { ROAD_HIT_TARGET, ROAD_ID_PROPERTY } from "@/features/map/scene/groups/drawnRoads";
import type { Map as MapLibreMap, MapGeoJSONFeature, MapMouseEvent, MapTouchEvent, Subscription } from "maplibre-gl";

import type { Coordinates, RoadMapLayerView, RouteSegmentDetail, SelectedRouteSegment } from "@/types/route";
import { segmentPath } from "@/lib/routeDistance";
import { fetchRoadsAt, ROAD_TILE_MAX_ZOOM, ROAD_TILE_MIN_ZOOM } from "@/features/map/regionApi";
import type { MapScene } from "@/features/map/scene/mapScene";
import {
  ROUTE_HIT_TARGET_CANDIDATE,
  ROUTE_HIT_TARGET_SEGMENT,
  ROUTE_HIT_TARGET_EDIT_OPTION,
} from "@/features/map/scene/groups/routes";
import { ROUTE_SEGMENT_INDEX_PROPERTY } from "@/features/map/scene/groups/routeSources";
import { POINT_HIT_TARGET } from "@/features/map/scene/groups/points";
import { shownRoadTracksOf } from "@/features/map/scene/groups/roadLines";
import { withFreshFrames } from "@/features/map/useTimeFrames";
import type { MapLook } from "@/features/map/view/mapLook";
import { distinctFacilities, facilityOf } from "@/components/MapPopup/facilityRows";
import type { MapPopup, MapPopupControls } from "@/features/map/MapView/useMapPopups";
import { pointMembers } from "@/lib/mapDisplay/pointLayers";
import { nearestEdge } from "@/lib/localPlane";
import { groundMetersPerPixel } from "@/lib/mapScale";
import { MapGestures, type MapGestureAction } from "@/features/map/MapView/mapGestures";
import { TAP_CONFIRM_MS } from "@/features/map/MapView/tapConfirm";
import { openableFeatureAmong, pointsAmong, type MapTapMode } from "@/features/map/MapView/mapTapHits";

/** 押した所から道を拾う幅（画素）。指の幅ほどずれても、その道を押したとみなす。 */
const ROAD_REACH_PX = 20;

/**
 * 地点`lngLat`から指の幅（`ROAD_REACH_PX`を地点の緯度と今の倍率で地面の m に直したもの）以内の道（近い順）。
 * 道の地図の線の層の値は、路面タイルのコマの印`frame`（地図が今塗っているコマ）の値。
 * 問うズームは地図の倍率を切り捨て、道のタイルがあるいちばん寄ったズームで頭打ちにする。道のタイルの無い引いた縮尺では問わずにnull。取れなければ投げる（内訳は`requestApi`が記録する）。
 */
export async function fetchRoadsNear(map: MapLibreMap, lngLat: readonly [number, number], frame?: string | null) {
  if (map.getZoom() < ROAD_TILE_MIN_ZOOM) return null;
  const z = Math.min(ROAD_TILE_MAX_ZOOM, Math.floor(map.getZoom()));
  const reachM = ROAD_REACH_PX * groundMetersPerPixel(lngLat[1], map.getZoom());
  return fetchRoadsAt(lngLat, z, reachM, frame);
}

/** 押した瞬間に読む、いまの画面の状態と知らせ先。 */
export interface MapTapState {
  scene: MapScene;
  look: MapLook;
  roadLayers: readonly RoadMapLayerView[];
  interactiveLayerIds: readonly string[];
  tapMode: MapTapMode;
  /** 走行中のロックの間か・ペンで帯を描いている間か。その間は押しても何もしない（雨粒・なぞる指を押しと取らない）。 */
  tapsLocked: boolean;
  /** 地図に出している小窓（無ければnull）。開いている間に何も無い所を押すと、小窓を閉じるだけにする。 */
  popup: MapPopup | null;
  onRouteSegmentSelect: (selection: SelectedRouteSegment | null) => void;
  /** 選んでいる候補。押した区間は、この候補の同じ番号の区間。 */
  selectedRoute: { readonly segments: readonly RouteSegmentDetail[] } | null;
  /** 点の位置を、選んでいるルートに当てたルートの上の位置。ルートを選んでいない・ルートの形が無ければnull。 */
  sidePointAlong: (lngLat: readonly [number, number]) => { km: number; offsetM: number } | null;
  /** ルート編集の間に、ルートの線を押したとき（押した所）。 */
  onEditRoutePress: (id: string, at: Coordinates) => void;
  onRouteSelect: (routeId: string) => void;
  /** 地図に描いた帯を押したとき（0から数えた帯の番号と、押した所）。描く間に帯の無い所を押したときは、番号がnull。 */
  onBandPress: (index: number | null, at: Coordinates) => void;
  /** 必ず通る道（番号）を押したとき。 */
  onRoadPress: (id: number, at: Coordinates) => void;
}

/** 押した所（緯度経度と、地図の左上からの画素）。マウスの出来事も指の出来事も持つ。 */
type PointedAt = Pick<MapMouseEvent, "lngLat" | "point">;
const coordinatesOf = ({ lngLat }: PointedAt): Coordinates => ({ latitude: lngLat.lat, longitude: lngLat.lng });

/** 地図を押す・なぞる操作を結ぶ。状態は押した瞬間に`current`から読む。外すときは返した関数を呼ぶ。
 *
 * 地図に触れた操作がタップか長押しか地図を動かす操作かは`features/map/MapView/mapGestures.ts: MapGestures`が決め、ここは地図の
 * 出来事をそこへ渡し、決まった操作を開く手続きへ渡す。渡す出来事は MapLibre の型が約束するもの（`touchstart`・`touchmove`・
 * `touchend`・`touchcancel`と、その`TouchEvent.touches`・`mousedown`・`click`・`contextmenu`・`movestart`・`moveend`
 * と、利用者の操作かを示す`originalEvent`）。 */
export function bindMapTaps(map: MapLibreMap, latest: { readonly current: MapTapState }, popups: MapPopupControls) {
  const gestures = new MapGestures();
  /** 受けるのを待っているタップ。 */
  let waitingTap: ReturnType<typeof setTimeout> | undefined;
  function cancelWaitingTap() {
    clearTimeout(waitingTap);
  }

  // 部品が返したことをする。タップですることは押した瞬間に決める。
  function act(action: MapGestureAction | null, e: PointedAt, tap?: () => void) {
    if (action === null || latest.current.tapsLocked) return;
    // 確かめを待っている押しは、次の押しで捨てる（後の押しだけを受け、先の押しで後に開いた小窓を閉じない）。
    cancelWaitingTap();
    if (action === "longPress") {
      if (latest.current.tapMode !== "band") handleLongPress(e);
    } else if (action === "tap") {
      handleTap(tap);
    } else {
      waitingTap = setTimeout(() => handleTap(tap), TAP_CONFIRM_MS);
    }
  }

  // 渡す地図の出来事は、MapLibre の型が約束するものだけ。指の数は元の出来事の`touches`から数える（MapLibre の`points`は、`touchend`
  // では離した指を数える）。
  const touch = (type: "touchmove" | "touchend" | "touchcancel") => (e: MapTouchEvent) =>
    act(gestures.handle({ type, at: e.point, fingers: e.originalEvent.touches.length }), e);
  // 地図の上に置いた部品（地点のピン等）から地図の器へ伝わった押しは、元の出来事の的が地図の絵でない。
  const onMap = (e: MapTouchEvent | MapMouseEvent) => e.originalEvent.target === map.getCanvas();
  const subscriptions: Subscription[] = [
    map.on("touchstart", (e) =>
      act(
        gestures.handle({ type: "touchstart", at: e.point, fingers: e.originalEvent.touches.length, onMap: onMap(e) }),
        e,
      ),
    ),
    map.on("touchmove", touch("touchmove")),
    map.on("touchend", touch("touchend")),
    map.on("touchcancel", touch("touchcancel")),
    map.on("mousedown", (e) => act(gestures.handle({ type: "mousedown", at: e.point, onMap: onMap(e) }), e)),
    map.on("click", (e) => {
      // ロックの間は何もしないので、押した所の地物を引かない。
      const tap = latest.current.tapsLocked ? null : tapAt(e);
      act(gestures.handle({ type: "click", hitsTarget: tap?.hitsTarget ?? false }), e, tap?.run);
    }),
    map.on("contextmenu", (e) => act(gestures.handle({ type: "contextmenu" }), e)),
    map.on("movestart", (e) => {
      const byUser = e.originalEvent !== undefined;
      if (byUser) cancelWaitingTap();
      gestures.handle({ type: "movestart", byUser });
    }),
    map.on("moveend", () => gestures.handle({ type: "moveend" })),
  ];

  // 長押しは、帯を描く間を除き、上に点や区間が描かれていても押した所に近い道を開く（どこにでも点が描かれる所で、道を
  // 開けなくならないように）。近くに道が無ければ、開いている小窓をそのまま残す。
  function handleLongPress(e: PointedAt) {
    roadAsk += 1;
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

  // その意味が開ける地物を開く。開ける物の無い所を押すと、描く間は帯の選びを外して描く前に開いた小窓を閉じ、ほかは小窓を開いている間は
  // 閉じるだけにし、開いていなければ開く意味の間は押した所の地点の小窓を開く。
  /** タップですることと、それが開ける地物に当たったか。 */
  function tapAt(e: PointedAt): { hitsTarget: boolean; run: () => void } {
    const features = interactiveFeaturesAt(e.point);
    const hit = openableAt(features);
    if (hit !== null) return { hitsTarget: true, run: () => openHit(hit, e, features) };
    const { popup, tapMode } = latest.current;
    if (tapMode === "band") {
      return {
        hitsTarget: false,
        run: () => {
          popups.close();
          latest.current.onBandPress(null, coordinatesOf(e));
        },
      };
    }
    if (popup !== null || tapMode !== "open") return { hitsTarget: false, run: popups.close };
    return { hitsTarget: false, run: () => popups.openSpot([e.lngLat.lng, e.lngLat.lat]) };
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

  // 押した所に近い道を backend に問い、近い順の先頭の道の小窓を開く。問う間に地図の押しの外で押して開いた小窓か押す意味が
  // 替わったら（ピンを押して小窓を開いた・描き始めた・走り出した）、答えは捨てる。区間の小窓は区間の選びから出るので比べない
  // （続きの検索の結果が届くと選びが外れ、利用者が何もしなくても替わる）。
  async function openRoadAt(e: PointedAt) {
    const ask = roadAsk;
    const openedOf = (popup: MapPopup | null) => (popup?.kind === "segment" ? null : popup);
    const { popup: asked, tapMode: askedMode, tapsLocked: askedLocked } = latest.current;
    const lngLat: [number, number] = [e.lngLat.lng, e.lngLat.lat];
    // 道の層の値は、地図が今塗っている路面タイルのコマで backend が求める（地図の線の色と同じ値）。押すたびの補助の操作なので、
    // 取れなければ道が無いのと同じに扱う（古い印で断られたら、コマの一覧を読み直す）。
    const near = await withFreshFrames(fetchRoadsNear(map, lngLat, latest.current.look.roadSurfaceFrame)).catch(
      () => null,
    );
    const road = near?.[0] ?? null;
    const { look, roadLayers, popup, tapMode, tapsLocked } = latest.current;
    if (ask !== roadAsk || road === null) return;
    if (openedOf(popup) !== openedOf(asked) || tapMode !== askedMode || tapsLocked !== askedLocked) return;
    popups.openRoad({
      tracks: shownRoadTracksOf(road.layers, roadLayers, look.layerVisibility, look.roadAvoidance),
      lngLat,
      shape: road.shape,
      properties: road.properties,
    });
  }

  function openEditOption(feature: MapGeoJSONFeature, e: PointedAt) {
    popups.close();
    latest.current.onEditRoutePress(String(feature.properties.routeId), coordinatesOf(e));
  }

  // 押した区間は、選んでいる候補の同じ番号の区間（地図の区間の線は番号と塗る値だけを持つ）。
  function openRouteSegment(feature: MapGeoJSONFeature, e: PointedAt) {
    const index = feature.properties[ROUTE_SEGMENT_INDEX_PROPERTY];
    const segment = typeof index === "number" ? latest.current.selectedRoute?.segments[index] : undefined;
    if (segment === undefined) return;
    // 区間の当たり判定は見た目の線より広いため、区間の小窓を置く点を区間の線上の最寄りの点へ寄せる。
    const path = segmentPath(segment);
    const tapped: [number, number] = [e.lngLat.lng, e.lngLat.lat];
    const [snappedLng, snappedLat] = nearestEdge(path, tapped)?.point ?? path[0] ?? tapped;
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
    [ROUTE_HIT_TARGET_EDIT_OPTION, openEditOption],
    [ROUTE_HIT_TARGET_SEGMENT, openRouteSegment],
    [ROUTE_HIT_TARGET_CANDIDATE, openRouteCandidate],
    [POINT_HIT_TARGET, openPoint],
    [
      BAND_HIT_TARGET,
      (feature, e) =>
        latest.current.onBandPress(Number(feature.properties[BAND_NUMBER_PROPERTY]) - 1, coordinatesOf(e)),
    ],
    [
      ROAD_HIT_TARGET,
      (feature, e) => latest.current.onRoadPress(Number(feature.properties[ROAD_ID_PROPERTY]), coordinatesOf(e)),
    ],
  ]);

  function handleMouseMove(e: MapMouseEvent) {
    const hit = openableAt(interactiveFeaturesAt(e.point));
    map.getCanvas().style.cursor = hit !== null ? "pointer" : "";
  }

  subscriptions.push(map.on("mousemove", handleMouseMove));
  return () => {
    cancelWaitingTap();
    for (const subscription of subscriptions) subscription.unsubscribe();
  };
}
