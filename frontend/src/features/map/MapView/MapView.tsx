"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { Map as MapLibreMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";

import type { Coordinates, SpotPlacement, SpotState, RouteCandidate, SelectedRouteSegment } from "@/types/route";
import type { RoadSectionView } from "@/features/map/MapView/RoadInspectorPopup";
import type { SpotAreaView } from "@/features/map/MapView/MapPopupContent";
import { type BandEditing, useBandEditing } from "@/features/map/MapView/BandControls";
import { BandMarkTags } from "@/features/map/MapView/BandMarkTag";
import { applyScene } from "@/features/map/scene/applyToMap";
import { buildMapScene } from "@/features/map/scene/buildScene";
import { interactiveSceneLayerIds } from "@/features/map/scene/mapScene";
import { sceneInputsFrom } from "@/features/map/scene/sceneInputs";
import type { MapLook } from "@/features/map/view/mapLook";
import { useMapCatalog } from "@/features/map/useMapCatalog";
import { useJmaTileIndex } from "@/features/map/useJmaTileIndex";
import MapNavigationControl from "@/features/map/MapNavigationControl/MapNavigationControl";
import MapLoadStatus from "@/features/map/MapView/MapLoadStatus";
import { type CameraRequest, fitPath, revealPath, revealPoint } from "@/features/map/MapView/mapCamera";
import { bindMapTaps } from "@/features/map/MapView/mapTaps";
import type { MapTapMode } from "@/features/map/MapView/mapTapHits";
import { useMapLifecycle } from "@/features/map/MapView/useMapLifecycle";
import { useMapPopupMount } from "@/features/map/MapView/useMapPopupMount";
import { useMapPopups, type OpenedPopup } from "@/features/map/MapView/useMapPopups";
import { useRideFollow, type RideFollow } from "@/features/map/MapView/useRideFollow";
import { useSectionFocus } from "@/features/map/MapView/useSectionFocus";
import { useStreetViewAim } from "@/features/map/MapView/useStreetViewAim";
import { type TurnMarkPoint, useTurnMark } from "@/features/map/MapView/useTurnMark";
import { popupMapMarksOf, usePopupMapMarks } from "@/features/map/MapView/usePopupMapMarks";
import { useRoadInspection } from "@/features/map/MapView/RoadInspectorPopup";
import { REGULATION_TAB, type PopupMapMark } from "@/components/MapPopup/MapPopupParts";
import { regulationRows } from "@/lib/regulationRows";
import { useRouteNameTag } from "@/features/map/MapView/useRouteNameTag";
import { MapPinMark, type MapPin } from "@/features/map/MapView/MapPin";
import { RouteTag } from "@/features/map/MapView/RouteTag";
import { useDebugEnabled } from "@/hooks/useDebugLog";
import { observeMapFrameTimes } from "@/lib/mapFrameLog";
import type { RouteEditLook, RouteMarks } from "@/lib/mapDisplay/routeEditLook";
import { routeSide } from "@/lib/mapDisplay/sidePoints";
import { segmentPath } from "@/lib/routeDistance";
import type { PlacedAim } from "@/features/map/StreetViewAim/streetViewAim";
import type { BasemapRoadWidth } from "@/features/map/layers/basemapRoadWidth";

interface MapViewProps {
  routes: RouteCandidate[];
  selectedRouteId: string | null;
  /** 選んでいる候補の名前（カードと同じ語）。ルートの線の中ほどに札で出す。走っている間は出さない。 */
  selectedRouteName: string | null;
  /** ルート編集の間に、選んでいるルートの線に替えて描くもの（編集していなければnull）。 */
  edit: RouteEditLook | null;
  /** 見せているルートに置く札と、囲む区間。 */
  marks: RouteMarks;
  /** 地図に出す地点の印（条件の地点か、ルート編集で置いたもの）。 */
  pins: readonly MapPin[];
  /** ルート編集の間に、ルートの線を押したとき。 */
  onEditRoutePress: (routeId: string, at: Coordinates) => void;
  /** 地図を作るときの中心。 */
  location: Coordinates;
  /** 地図の見え方（`features/map/view/useMapView`）。状態そのものと地図からのイベントだけで、
   * 画面の設定のような共有の源泉から導けるものはここで読む。 */
  look: MapLook;
  /** 押して選んでいる区間。地図は押した地点に印を立て、その区間の範囲を縁取る（選んでも地図は動かさない）。 */
  selectedRouteSegment: SelectedRouteSegment | null;
  /** 選んでいる区間が見えている所の外にあるかが変わりうるとき（区間を選び直した・地図が動き終えた）に呼ばれる。 */
  onSegmentOutsideChange: (outside: boolean) => void;
  /** ルートの区間を押したとき。選びを外す押し方（何も無い所・ほかの道）をしたときと、小窓を閉じたときは null。 */
  onRouteSegmentSelect: (selection: SelectedRouteSegment | null) => void;
  /** 走りたい所として描いた帯と、描く・直す操作。 */
  bandEditing: BandEditing;
  /** 地図を押したときの意味（効いているパネルが決める）。 */
  tapMode: MapTapMode;
  /** 条件の地点を置ける間か（地点の小窓に置くボタンを出す）。 */
  routeMarksShown: boolean;
  /** 走りたい所の帯と必ず通る道を出すか。出さない間は、帯の押しも無い。 */
  bandsShown: boolean;
  /** 押して開いた小窓（呼ぶ側が持つ。区分を選び直すと閉じる）と、それを変える手続き。 */
  popup: OpenedPopup | null;
  onPopupChange: (popup: OpenedPopup | null) => void;
  /** 地点の小窓のボタンで、押した所を出発地・経由地・目的地に置く・保存する（小窓は閉じる）。`name`は置く地点の名前。 */
  onSpotPlace: (at: Coordinates, name: string | null, as: SpotPlacement) => void;
  /** 押した所`at`の、小窓のボタンが要る状態（保存しているか・経由地をまだ足せないか）。 */
  spotState: (at: Coordinates) => SpotState;
  /** 候補の線を押したとき（地図は動かさない）。 */
  onRouteSelect: (routeId: string) => void;
  /** 選んでいる区間の小窓の中身（ページが描く）。出さなければnull。地図で押しても、グラフで選んでも出す。 */
  segmentDetail: ReactNode | null;
  /** 押した道の事実を描く（ページが描く。区間の小窓と同じ部品）。 */
  roadSection: RoadSectionView;
  /** 押した所の辺りを引いて描く（ページが描く）。 */
  spotArea: SpotAreaView;
  /** 寄せの頼み（替わるたびに1回寄せる）。無ければnull。 */
  cameraRequest: CameraRequest | null;
  /** 走っていない間に点を出す現在地。出さなければnull（出発地のピンが現在地にあるとき等）。 */
  here: Coordinates | null;
  /** 走行モードの間だけ値がある。現在地の点を出し、追っている間は地図を現在地へ動かし続ける。 */
  ride: RideFollow | null;
  /** 選んだ候補の上で走り終えた距離（km）。そこまでのルートの線を薄める。走っていなければnull。 */
  travelledKm: number | null;
  /** 走行中に次に曲がる所の地点と向き。印を出す。無ければnull。 */
  turnPoint: TurnMarkPoint | null;
  /** Street View を開く地点と向きの矢印。出さなければnull。 */
  streetViewAim: PlacedAim | null;
  /** 矢印の点をつまんで動かした・つまみを回した・離して道へ寄せたとき。 */
  onStreetViewAimChange: (aim: PlacedAim) => void;
}

/** ルートの線を薄める境目の刻み（m）。走った距離が変わるたびに薄める所を動かすと、走っている間ずっと地図の中身を組み直して
 * ルートの線を入れ直す（電池を食う）ので、この刻みをまたいだときだけ動かす。刻みは寄せた倍率で現在地の印に隠れる程度の長さ。 */
const TRAVELLED_SHADE_STEP_M = 25;
const NO_MARKS: readonly PopupMapMark[] = [];

/** 走った距離（km）を、薄める境目の刻みへ切り下げる（まだ走っていない所を薄めない）。 */
function shadedTravelledKm(km: number): number {
  return (Math.floor((km * 1000) / TRAVELLED_SHADE_STEP_M) * TRAVELLED_SHADE_STEP_M) / 1000;
}

export default function MapView({
  routes,
  selectedRouteId,
  selectedRouteName,
  edit,
  marks,
  pins,
  onEditRoutePress,
  location,
  look,
  roadSection,
  spotArea,
  selectedRouteSegment,
  onSegmentOutsideChange,
  onRouteSegmentSelect,
  bandEditing,
  tapMode,
  routeMarksShown,
  bandsShown,
  popup: openedPopup,
  onPopupChange,
  onSpotPlace,
  spotState,
  onRouteSelect,
  segmentDetail,
  cameraRequest,
  here,
  ride,
  travelledKm,
  turnPoint,
  streetViewAim,
  onStreetViewAimChange,
}: MapViewProps) {
  const tPin = useTranslations("map.pin");
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const {
    shown: popup,
    controls: popups,
    backToSegment,
    tab: popupTab,
    chooseTab,
    reveal,
    revealed,
  } = useMapPopups(openedPopup, onPopupChange, selectedRouteSegment, onRouteSegmentSelect);
  const mapCatalog = useMapCatalog(look.mapTheme);
  // 選んでいる区間（選んでいる候補の区間のときだけ）と、その形。
  const selectedRoute = routes.find((route) => route.id === selectedRouteId) ?? null;
  const selectedSegments = selectedRoute?.segments;
  const selectedSection =
    selectedRouteSegment !== null && selectedSegments?.includes(selectedRouteSegment.segment) === true
      ? selectedRouteSegment.segment
      : null;
  const selectedSectionPath = useMemo(
    () => (selectedSection === null ? null : segmentPath(selectedSection)),
    [selectedSection],
  );
  // 選んでいるルートの線と、点の小窓の点をそれに当てる関数（候補を選び直したときだけ組み直す）。
  const side = useMemo(() => (selectedSegments === undefined ? null : routeSide(selectedSegments)), [selectedSegments]);
  // 背景の地図が道を描く太さの式。背景の地図を読み込むまでは無い。
  const [basemapRoadWidth, setBasemapRoadWidth] = useState<BasemapRoadWidth | null>(null);
  // 太さの式は関数なので、状態の更新の関数として呼ばれないよう包んでしまう。
  const keepBasemapRoadWidth = useCallback((width: BasemapRoadWidth) => setBasemapRoadWidth(() => width), []);
  // 帯を出さない間は、選んだ帯の札も閉じる。
  const bandEditor = useBandEditing(mapRef, bandsShown ? bandEditing : { ...bandEditing, bands: [] });
  const allRoads = bandEditing.search?.roads.roads;
  const shownRoads = useMemo(() => (bandsShown ? (allRoads ?? []) : []), [bandsShown, allRoads]);
  const roadMarks = useMemo(
    () => shownRoads.map(({ road, joins }) => ({ id: road.id, line: road.line, joined: joins !== null && joins > 0 })),
    [shownRoads],
  );
  // 小窓が見せている区間・道の規制（道は取った事実の規制）。
  const roadInspection = useRoadInspection(popup?.kind === "road" ? popup.properties : null);
  const shownRegulations =
    popup?.kind === "segment" ? popup.segment.segment.regulations : roadInspection.data?.section?.regulations;
  // 規制のタブを見せている間、地図に出す番号の印。null なら規制を出していない。
  const popupMarks = useMemo(
    () => (popupTab === REGULATION_TAB && shownRegulations ? popupMapMarksOf(shownRegulations) : null),
    [popupTab, shownRegulations],
  );
  // 警察の台帳の写しの規制（参考の行）をタブに並べている間は、その出典を地図に出す。
  const regulationCited = useMemo(
    () =>
      popupTab === REGULATION_TAB &&
      shownRegulations !== undefined &&
      regulationRows(shownRegulations).some(({ row }) => !row.followed),
    [popupTab, shownRegulations],
  );
  const shadedKm = travelledKm === null ? null : shadedTravelledKm(travelledKm);
  const routePath = side?.path ?? null;
  const scene = useMemo(() => {
    // 詳細を見ている道か、地点・点の小窓が指す所か、Street View の矢印を寄せた道。強調も scene の一部として当てる。
    const inspectedShape =
      popup?.kind === "road"
        ? popup.shape
        : popup?.kind === "spot" || popup?.kind === "point"
          ? [popup.lngLat]
          : (streetViewAim?.road ?? null);
    return buildMapScene(
      sceneInputsFrom({
        look,
        basemapRoadWidth,
        catalog: mapCatalog,
        routes,
        selectedRouteId,
        edit,
        ringed: marks.ringed,
        inspectedShape,
        travelledKm: shadedKm,
        selectedSection,
        routePath,
        bands: bandsShown ? bandEditing.bands : [],
        selectedBand: bandEditor.selectedBand,
        bandRefused: bandEditing.refused,
        roads: roadMarks,
        selectedRoad: bandEditor.selectedRoad,
        roadStart: bandEditor.roadStart,
        regulationCited,
      }),
    );
  }, [
    look,
    basemapRoadWidth,
    mapCatalog,
    routes,
    selectedRouteId,
    edit,
    marks.ringed,
    popup,
    streetViewAim?.road,
    shadedKm,
    selectedSection,
    routePath,
    bandsShown,
    bandEditing.bands,
    bandEditor.selectedBand,
    bandEditing.refused,
    roadMarks,
    bandEditor.selectedRoad,
    bandEditor.roadStart,
    regulationCited,
  ]);
  // 押せるのは scene が当たり判定を宣言したレイヤーだけ。
  const interactiveLayerIds = useMemo(() => interactiveSceneLayerIds(scene), [scene]);
  // 走行中のロックの間と描く間は、ピンと小窓を止める。地図を押すのは、描く間もペンを切っていれば帯を選べる（押す意味の`band`）。
  const tapsLocked = (ride?.locked ?? false) || bandEditing.drawing;
  // 帯と道の札は、ロックしていない間で、描く間か、押して描く間に入れる間だけ押せる。
  const tagsPressable = !(ride?.locked ?? false) && (bandEditing.drawing || bandEditing.onStart !== undefined);
  // 地図のイベント（初期化のeffectで一度だけ登録する）が、いまのpropsを読むための参照。
  const latestProps = {
    scene,
    look,
    roadLayers: mapCatalog.roadLayers,
    interactiveLayerIds,
    tapMode,
    tapsLocked: (ride?.locked ?? false) || bandEditor.pen,
    popup,
    onRouteSegmentSelect: (selection: SelectedRouteSegment | null) => {
      if (selection !== null) popups.revealSelected(selection);
      onRouteSegmentSelect(selection);
    },
    sidePointAlong: (lngLat: readonly [number, number]) => side?.locate(lngLat, travelledKm) ?? null,
    onEditRoutePress,
    onRouteSelect,
    onBandPress: bandEditor.onPress,
    onRoadPress: bandEditor.onRoadPress,
    ride,
    selectedRoute,
    selectedSectionPath,
  };
  const latest = useRef(latestProps);
  useEffect(() => {
    latest.current = latestProps;
  });

  // スタイルを差し替えた後、いまの宣言を空から当て直す。
  const redrawFromCurrentProps = useCallback((map: MapLibreMap) => {
    applyScene(map, latest.current.scene, { basemap: latest.current.look.mapTheme, reset: true });
  }, []);

  const getLook = useCallback(() => latest.current.look, []);

  // JMAタイルの在否インデックスを定期取得し、空と分かっているタイルの要求を間引く。
  useJmaTileIndex();

  const { mapBearing, styleLoadFailed, initialTilesLoading, recomputeLayerDataStatus } = useMapLifecycle(
    mapContainerRef,
    mapRef,
    {
      initialCenter: location,
      bindInteractions: (map) => bindMapTaps(map, latest, popups),
      getLook,
      layers: mapCatalog.layers,
      refreshToken: look.refreshToken,
      redraw: redrawFromCurrentProps,
      onBasemapRoadWidth: keepBasemapRoadWidth,
    },
  );

  // デバッグモードの間は、地図の長いコマで時間を使った段をデバッグログへ出す（地図は上の`useMapLifecycle`が先に作る）。
  const debugEnabled = useDebugEnabled();
  useEffect(() => {
    const map = mapRef.current;
    return debugEnabled && map ? observeMapFrameTimes(map) : undefined;
  }, [debugEnabled]);
  // ルート編集の印は、ペンを入れている間は、上からも描けるよう地図へ通す。
  const pinsMovable = edit !== null ? !bandEditor.pen : tapMode === "open" && !tapsLocked;

  const rideControls = useRideFollow(mapRef, ride, here);
  const turnMarkContent = useTurnMark(mapRef, turnPoint);
  const popupMarkContents = usePopupMapMarks(mapRef, popupMarks ?? NO_MARKS);
  const routeNameTag = useRouteNameTag(mapRef, ride === null ? (side?.middle ?? null) : null, selectedRouteName);
  useStreetViewAim(mapRef, streetViewAim, onStreetViewAimChange);
  const focus = useSectionFocus(mapRef, {
    sectionPath: selectedSectionPath,
    popupOpen: popup !== null,
    onOutsideChange: onSegmentOutsideChange,
    ride,
  });
  const popupContent = useMapPopupMount(mapRef, {
    shown: popup,
    controls: popups,
    segmentDetail,
    segmentPath: selectedSectionPath,
    roadSection,
    spotArea,
    travelledKm,
    onBackToSegment: backToSegment,
    // 小窓の虫眼鏡は「地図をこの場所へ移動」なので、見えていても真ん中へ動かす。
    onFocus: (shape) => focus(shape, 0, true),
    onSpotPlace: (at: Coordinates, name: string | null, as: SpotPlacement) => {
      popups.close();
      onSpotPlace(at, name, as);
    },
    spotState,
    placing: routeMarksShown,
    mapMarks: popupMarks,
    tab: popupTab,
    onTabChange: chooseTab,
    // 道は、事実を取り終えてから寄せる（中身の高さと、規制のタブなら印の所を知ってから）。
    reveal: reveal && !roadInspection.isFetching,
    onRevealed: revealed,
    onMakeRoom: focus,
    locked: tapsLocked,
  });

  // 寄せの頼みが替わったら、その操作の更新を描いたあとで1回寄せる（同じ操作のあとの更新が替えた板・窓・帯の覆いで測る）。
  useEffect(() => {
    const map = mapRef.current;
    if (!map || cameraRequest === null) return;
    const { ride: rideNow, selectedSectionPath: sectionPath } = latest.current;
    switch (cameraRequest.kind) {
      case "point":
        revealPoint(map, cameraRequest.point, cameraRequest.evenIfVisible);
        return;
      case "route":
        if (rideNow?.following) return;
        if (cameraRequest.fill) fitPath(map, cameraRequest.path);
        else revealPath(map, cameraRequest.path);
        return;
      case "section":
        if (sectionPath !== null) focus(sectionPath);
        return;
      case "zoom":
        map.easeTo({ zoom: cameraRequest.zoom });
    }
  }, [cameraRequest, focus]);

  const basemapTheme = look.mapTheme;
  // 地図に載るもの（面・道路の線・レンズ・点・気象・ルート）は、1つの scene として
  // 組み立てて1本の経路で当てる。**表示・絞り込み・重なり順はすべてここを通る。**
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    applyScene(map, scene, { basemap: basemapTheme });
    // 表示をONにしたレイヤーの状態をすぐ出す（タイルがキャッシュ済みだとsourcedataが来ない）。
    recomputeLayerDataStatus();
  }, [scene, basemapTheme, recomputeLayerDataStatus]);

  return (
    <div style={{ position: "relative", width: "100%", height: "100%" }}>
      <div ref={mapContainerRef} style={{ width: "100%", height: "100%" }} />
      {/* 端を置く番の間は、同じ所に置けるもののパレットを出す。 */}
      {!bandEditing.edit?.placing && (
        <MapNavigationControl
          bearing={mapBearing}
          onZoomIn={() => mapRef.current?.zoomIn()}
          onZoomOut={() => mapRef.current?.zoomOut()}
          onBearingChange={(bearing) => mapRef.current?.setBearing(bearing)}
          onResetNorth={() => mapRef.current?.easeTo({ bearing: 0 })}
          ride={
            ride && {
              headingUp: ride.headingUp,
              following: ride.following,
              onCompass: rideControls.onCompass,
              zoomBase: ride.zoomBase,
              onNextZoom: rideControls.onNextZoom,
            }
          }
        />
      )}
      <MapLoadStatus loading={initialTilesLoading} failed={styleLoadFailed} />
      {popupContent}
      {turnMarkContent}
      {popupMarkContents}
      {routeNameTag}
      {!initialTilesLoading &&
        pins.map((pin) => {
          const { name, index, at, onMove } = pin;
          const movable = pinsMovable && onMove !== undefined;
          const press =
            edit === null
              ? { run: () => popups.openSpot([...at]), usage: tPin("openUsage") }
              : bandEditing.drawing && index !== undefined
                ? { run: () => bandEditor.onWaypointPress(index), usage: tPin("chooseUsage") }
                : undefined;
          return (
            <MapPinMark
              key={`${name}-${movable}-${onMove !== undefined}`}
              mapRef={mapRef}
              pin={pin}
              movable={movable}
              selected={index === bandEditor.selectedWaypoint}
              press={press}
            />
          );
        })}
      {marks.tags.map((tag) => (
        <RouteTag key={tag.key} mapRef={mapRef} tag={tag} />
      ))}
      {!initialTilesLoading && (
        <BandMarkTags
          mapRef={mapRef}
          bands={bandsShown ? bandEditing.bands : []}
          roads={shownRoads}
          selectedBand={bandEditor.selectedBand}
          selectedRoad={bandEditor.selectedRoad}
          pressable={tagsPressable}
          onBandPress={bandEditor.chooseBand}
          onRoadPress={bandEditor.chooseRoad}
        />
      )}
      {bandEditor.controls}
    </div>
  );
}
