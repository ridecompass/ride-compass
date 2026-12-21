"use client";

import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import type { Map as MapLibreMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";

import type {
  Coordinates,
  LocationSource,
  SpotPlacement,
  SpotState,
  RouteCandidate,
  SectionFacts,
  SelectedRouteSegment,
} from "@/types/route";
import type { RoadSectionView } from "@/features/map/MapView/RoadInspectorPopup";
import type { SpotAreaView } from "@/features/map/MapView/MapPopupContent";
import { type BandEditing, useBandEditing } from "@/features/map/MapView/BandControls";
import { applyScene } from "@/features/map/scene/applyToMap";
import { spliceEndPoints, type SplicedSegmentInput, type SpliceStretchInput } from "@/features/map/scene/sceneInputs";
import { mapDisplay } from "@/types/generated/mapDisplay";
import type { MapLook } from "@/features/map/view/mapLook";
import { useMapCatalog } from "@/features/map/useMapCatalog";
import { useJmaTileIndex } from "@/features/map/useJmaTileIndex";
import MapNavigationControl from "@/features/map/MapNavigationControl/MapNavigationControl";
import MapLoadStatus from "@/features/map/MapView/MapLoadStatus";
import { fitPaths, type MapCamera, revealPath, revealPoint } from "@/features/map/MapView/mapCamera";
import { bindMapTaps } from "@/features/map/MapView/mapTaps";
import type { MapTapMode } from "@/features/map/MapView/mapTapHits";
import { useMapLifecycle } from "@/features/map/MapView/useMapLifecycle";
import { useMapMarkers } from "@/features/map/MapView/useMapMarkers";
import { useMapPopupMount } from "@/features/map/MapView/useMapPopupMount";
import { useMapPopups, type OpenedPopup } from "@/features/map/MapView/useMapPopups";
import { useMapScene } from "@/features/map/MapView/useMapScene";
import { useRideFollow, type RideFollow } from "@/features/map/MapView/useRideFollow";
import { useSectionFocus } from "@/features/map/MapView/useSectionFocus";
import { useStreetViewAim } from "@/features/map/MapView/useStreetViewAim";
import { type TurnMarkPoint, useTurnMark } from "@/features/map/MapView/useTurnMark";
import { usePopupMapMarks } from "@/features/map/MapView/usePopupMapMarks";
import { useRoadInspection } from "@/features/map/MapView/RoadInspectorPopup";
import { REGULATION_TAB, type PopupMapMark } from "@/components/MapPopup/MapPopupParts";
import { regulationRows } from "@/lib/regulationRows";
import { useRouteNameTag } from "@/features/map/MapView/useRouteNameTag";
import { useDebugEnabled } from "@/hooks/useDebugLog";
import { haversineKm } from "@/lib/geoDistance";
import { observeMapFrameTimes } from "@/lib/mapFrameLog";
import { routeSide } from "@/lib/mapDisplay/sidePoints";
import { segmentPath } from "@/lib/routeDistance";
import type { PlacedAim } from "@/features/map/StreetViewAim/streetViewAim";
import type { BasemapRoadWidth } from "@/features/map/layers/basemapRoadWidth";

interface MapViewProps {
  routes: RouteCandidate[];
  selectedRouteId: string | null;
  /** 選んでいる候補の名前（カードと同じ語）。ルートの線の中ほどに札で出す。走っている間は出さない。 */
  selectedRouteName: string | null;
  // 比較相手が別の道を通る区間。空なら帯を出さない。
  spliceStretches: readonly SpliceStretchInput[];
  /** 編集中に「いま作っているルート」として描く座標列（編集していなければnull）。 */
  splicedRoute: readonly GeoJSON.Position[] | null;
  /** 編集中に今のルートの代わりに描く区間（編集していなければnull）。 */
  splicedSegments: readonly SplicedSegmentInput[] | null;
  /** 乗り換えられる区間の帯をタップしたときに呼ばれる（`SpliceStretchInput.index`）。
   * 選ぶ操作の中心を地図へ置くためのもの——パネルの行だけで選ばせると、どの行がどの帯かを
   * 目で対応づける必要がある。 */
  onSpliceStretchSelect: (index: number) => void;
  location: Coordinates;
  /** 出発地点の色。位置が取れず既定の地点（"default"）のときだけ灰色にする。 */
  locationSource: LocationSource;
  /** 地図の見え方（`features/map/view/useMapView`）。状態そのものと地図からのイベントだけで、
   * 画面の設定のような共有の源泉から導けるものはここで読む。 */
  look: MapLook;
  /** 押して選んでいる区間。地図は押した地点に印を立て、その区間の範囲を縁取る（選んでも地図は動かさない）。 */
  selectedRouteSegment: SelectedRouteSegment | null;
  /** 選んでいる区間が見えている所の外にあるかが変わりうるとき（区間を選び直した・地図が動き終えた）に呼ばれる。 */
  onSegmentOutsideChange: (outside: boolean) => void;
  /** ルートの区間を押したとき・印を押して選択を外したとき・区間の小窓を閉じたか別の中身へ入れ替えたとき（null）。 */
  onRouteSegmentSelect: (selection: SelectedRouteSegment | null) => void;
  /** 経由地（通る順）。 */
  waypoints: Coordinates[];
  /** 走りたい所として描いた帯と、描く・直す操作。 */
  bandEditing: BandEditing;
  /** 目的地（あれば片道のルート）。 */
  destination: Coordinates | null;
  /** 地図を押したときの意味（効いているパネルが決める）。 */
  tapMode: MapTapMode;
  /** 地点のピン（出発地・経由地・目的地）と走りたい所の帯を出すか。出さない間は、ピンと帯の押しも無い。 */
  routeMarksShown: boolean;
  /** 押して開いた小窓（呼ぶ側が持つ。区分を選び直すと閉じる）と、それを変える手続き。 */
  popup: OpenedPopup | null;
  onPopupChange: (popup: OpenedPopup | null) => void;
  /** 地点の小窓のボタンで、押した所を出発地・経由地・目的地に置く・保存する（小窓は閉じる）。`name`は置く地点の名前。 */
  onSpotPlace: (at: Coordinates, name: string | null, as: SpotPlacement) => void;
  /** 押した所`at`の、小窓のボタンが要る状態（保存しているか・経由地をまだ足せないか）。 */
  spotState: (at: Coordinates) => SpotState;
  /** 出発地のピンをつかんで動かしたとき。 */
  onOriginMove: (coordinates: Coordinates) => void;
  /** 経由地のピンをつかんで動かしたとき（該当indexの座標を差し替え）。 */
  onWaypointMove: (index: number, coordinates: Coordinates) => void;
  /** 目的地のピンをつかんで動かしたとき。 */
  onDestinationMove: (coordinates: Coordinates) => void;
  /** 候補の線を押したとき（地図は動かさない）。 */
  onRouteSelect: (routeId: string) => void;
  /** 選んでいる区間の小窓の中身（ページが描く）。出さなければnull。地図で押しても、グラフで選んでも出す。 */
  segmentDetail: ReactNode | null;
  /** 押した道の事実を描く（ページが描く。区間の小窓と同じ部品）。 */
  roadSection: RoadSectionView;
  /** 押した所の辺りを引いて描く（ページが描く）。 */
  spotArea: SpotAreaView;
  /** 地図を寄せる口を受ける参照（操作の手続きが呼ぶ）。 */
  cameraRef: Ref<MapCamera>;
  /** 走っていない間に点を出す現在地。出さなければnull（出発地のピンが現在地にあるとき等）。 */
  here: Coordinates | null;
  /** 走行モードの間だけ値がある。現在地の点を出し、追っている間は地図を現在地へ動かし続ける。 */
  ride: RideFollow | null;
  /** 選んだ候補の上で走り終えた距離（km）。そこまでのルートの線を薄める。走っていなければnull。 */
  travelledKm: number | null;
  /** 走行中に次に曲がる所の地点と向き。印を出す。無ければnull。 */
  turnPoint: TurnMarkPoint | null;
  /** いまの「負荷の色分け」の周りの道の塗りが走行中の進む向きで決まる（方位磁針のボタンに印を付ける）。 */
  compassLinked: boolean;
  /** Street View を開く地点と向きの矢印。出さなければnull。 */
  streetViewAim: PlacedAim | null;
  /** 矢印の点をつまんで動かした・つまみを回した・離して道へ寄せたとき。 */
  onStreetViewAimChange: (aim: PlacedAim) => void;
}

/** ルートの線を薄める境目の刻み（m）。走った距離が変わるたびに薄める所を動かすと、走っている間ずっと地図の中身を組み直して
 * ルートの線を入れ直す（電池を食う）ので、この刻みをまたいだときだけ動かす。刻みは寄せた倍率で現在地の印に隠れる程度の長さ。 */
const TRAVELLED_SHADE_STEP_M = 25;
const NO_MARKS: readonly PopupMapMark[] = [];

/** 規制の並び（`lib/regulationRows.ts: regulationRows`。規制のタブの行と同じ番号）のうち、地図で指す所のある規制の番号の印。 */
function mapMarksOf(regulations: SectionFacts["regulations"]): readonly PopupMapMark[] {
  return regulationRows(regulations).flatMap(({ row, number }) =>
    number === null || row.latitude === null || row.longitude === null
      ? []
      : [
          {
            number,
            latitude: row.latitude,
            longitude: row.longitude,
            bearingDeg: row.bearing_deg,
            exitBearingDeg: row.exit_bearing_deg,
          },
        ],
  );
}

/** 線の辺ごとの長さ（km）。 */
function edgeKms(path: readonly GeoJSON.Position[]): number[] {
  return path
    .slice(1)
    .map(([lng, lat], i) =>
      haversineKm({ longitude: path[i][0], latitude: path[i][1] }, { longitude: lng, latitude: lat }),
    );
}

/** 線の道のりの真ん中の点。 */
function pathMiddle(path: readonly GeoJSON.Position[]): [number, number] {
  const lengths = edgeKms(path);
  let rest = lengths.reduce((sum, length) => sum + length, 0) / 2;
  for (const [i, length] of lengths.entries()) {
    if (rest <= length && length > 0) {
      const t = rest / length;
      const [fromLng, fromLat] = path[i];
      const [toLng, toLat] = path[i + 1];
      return [fromLng + (toLng - fromLng) * t, fromLat + (toLat - fromLat) * t];
    }
    rest -= length;
  }
  const [lng, lat] = path[path.length - 1];
  return [lng, lat];
}

/** 編集中の候補の名前の札の位置: 選んでいる入れ替え先で外れる区間を除いて残る線のうち、長い方の真ん中。 */
function splicedTagAt(
  route: readonly GeoJSON.Position[],
  replaced: readonly GeoJSON.Position[] | null,
): [number, number] | null {
  if (route.length < 2) return null;
  const start =
    replaced === null ? -1 : route.findIndex(([lng, lat]) => lng === replaced[0][0] && lat === replaced[0][1]);
  const parts =
    replaced === null || start < 0
      ? []
      : [route.slice(0, start + 1), route.slice(start + replaced.length - 1)].filter((part) => part.length > 1);
  if (parts.length === 0) return pathMiddle(route);
  const length = (part: readonly GeoJSON.Position[]) => edgeKms(part).reduce((sum, km) => sum + km, 0);
  return pathMiddle(parts.reduce((longest, part) => (length(part) > length(longest) ? part : longest)));
}

/** 走った距離（km）を、薄める境目の刻みへ切り下げる（まだ走っていない所を薄めない）。 */
function shadedTravelledKm(km: number): number {
  return (Math.floor((km * 1000) / TRAVELLED_SHADE_STEP_M) * TRAVELLED_SHADE_STEP_M) / 1000;
}

export default function MapView({
  routes,
  selectedRouteId,
  selectedRouteName,
  spliceStretches,
  splicedRoute,
  splicedSegments,
  onSpliceStretchSelect,
  location,
  locationSource,
  look,
  roadSection,
  spotArea,
  selectedRouteSegment,
  onSegmentOutsideChange,
  onRouteSegmentSelect,
  waypoints,
  bandEditing,
  destination,
  tapMode,
  routeMarksShown,
  popup: openedPopup,
  onPopupChange,
  onSpotPlace,
  spotState,
  onOriginMove,
  onWaypointMove,
  onDestinationMove,
  onRouteSelect,
  segmentDetail,
  cameraRef,
  here,
  ride,
  travelledKm,
  turnPoint,
  compassLinked,
  streetViewAim,
  onStreetViewAimChange,
}: MapViewProps) {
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
  // 詳細を見ている道か、地点・点の小窓が指す所か、Street View の矢印を寄せた道。強調も scene の一部として当てる。
  const inspectedShape =
    popup?.kind === "road"
      ? popup.shape
      : popup?.kind === "spot" || popup?.kind === "point"
        ? [popup.lngLat]
        : (streetViewAim?.road ?? null);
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
  // 入れ替えの端の点がピンと重なるか。地図の上の画素の距離で決めるので、倍率が変わり終えるたびに見直す。
  const [spliceEndsOnPin, setSpliceEndsOnPin] = useState<readonly boolean[]>([]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const ends = spliceEndPoints(spliceStretches);
    const shownPins = routeMarksShown ? [location, ...waypoints, ...(destination === null ? [] : [destination])] : [];
    const pins = shownPins.map(({ longitude, latitude }) => [longitude, latitude] as [number, number]);
    const update = () => {
      const onPin = ends.map((end) => {
        const at = map.project(end as [number, number]);
        return pins.some((pin) => {
          const p = map.project(pin);
          return Math.hypot(p.x - at.x, p.y - at.y) <= mapDisplay.route.spliceEndPx.ringRadius;
        });
      });
      setSpliceEndsOnPin((current) =>
        current.length === onPin.length && current.every((value, i) => value === onPin[i]) ? current : onPin,
      );
    };
    update();
    map.on("moveend", update);
    return () => {
      map.off("moveend", update);
    };
  }, [spliceStretches, routeMarksShown, location, waypoints, destination]);
  // 帯を出さない間は、選んだ帯の札も閉じる。
  const bandEditor = useBandEditing(mapRef, routeMarksShown ? bandEditing : { ...bandEditing, bands: [] });
  // 小窓が見せている区間・道の規制（道は取った事実の規制）。
  const roadInspection = useRoadInspection(popup?.kind === "road" ? popup.properties : null);
  const shownRegulations =
    popup?.kind === "segment" ? popup.segment.segment.regulations : roadInspection.data?.section?.regulations;
  // 規制のタブを見せている間、地図に出す番号の印。null なら規制を出していない。
  const popupMarks = useMemo(
    () => (popupTab === REGULATION_TAB && shownRegulations ? mapMarksOf(shownRegulations) : null),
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
  const { scene, interactiveLayerIds } = useMapScene({
    look,
    basemapRoadWidth,
    catalog: mapCatalog,
    routes,
    selectedRouteId,
    spliceStretches,
    splicedRoute,
    splicedSegments,
    spliceEndsOnPin,
    inspectedShape,
    travelledKm: travelledKm === null ? null : shadedTravelledKm(travelledKm),
    selectedRouteSegment,
    routePath: side?.path ?? null,
    bands: routeMarksShown ? bandEditing.bands : [],
    selectedBand: bandEditor.selectedBand,
    regulationCited,
  });
  // 走行中のロックの間と描く間は、ピンと小窓を止める。地図を押すのは、描く間もペンを切っていれば帯を選べる（押す意味の`band`）。
  const tapsLocked = (ride?.locked ?? false) || bandEditing.drawing;
  // 地図のイベント（初期化のeffectで一度だけ登録する）が、いまのpropsを読むための参照。
  const latestProps = {
    scene,
    look,
    roadLayers: mapCatalog.roadLayers,
    interactiveLayerIds,
    tapMode,
    tapsLocked: (ride?.locked ?? false) || bandEditor.pen,
    popupShown: popup !== null,
    onRouteSegmentSelect: (selection: SelectedRouteSegment | null) => {
      if (selection !== null) popups.revealSelected(selection);
      onRouteSegmentSelect(selection);
    },
    sidePointAlong: (lngLat: readonly [number, number]) => side?.locate(lngLat, travelledKm) ?? null,
    onSpliceStretchSelect,
    onRouteSelect,
    onBandSelect: bandEditor.onBandSelect,
    ride,
    selectedRoute,
    selectedSectionPath,
    spliceStretches,
  };
  const latest = useRef(latestProps);
  // 寄せる口は描き切った直後（下の`useLayoutEffect`）に読むので、それより前の同じ時に書き写す。
  useLayoutEffect(() => {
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

  // 地図を作るeffectより後に呼ぶ（印のeffectは地図ができてから走る）。
  // デバッグモードの間は、地図の長いコマで時間を使った段をデバッグログへ出す（地図は上の`useMapLifecycle`が先に作る）。
  const debugEnabled = useDebugEnabled();
  useEffect(() => {
    const map = mapRef.current;
    return debugEnabled && map ? observeMapFrameTimes(map) : undefined;
  }, [debugEnabled]);
  const markerContents = useMapMarkers(mapRef, {
    location,
    locationSource,
    waypoints,
    destination,
    pointsShown: routeMarksShown,
    pointsEditable: routeMarksShown && tapMode === "open" && !tapsLocked,
    onOriginMove,
    onWaypointMove,
    onDestinationMove,
    onPinPress: ({ latitude, longitude }) => popups.openSpot([longitude, latitude]),
  });

  const rideControls = useRideFollow(mapRef, ride, here);
  const turnMarkContent = useTurnMark(mapRef, turnPoint);
  const popupMarkContents = usePopupMapMarks(mapRef, popupMarks ?? NO_MARKS);
  const spliceTagAt = useMemo(
    () =>
      splicedRoute === null
        ? null
        : splicedTagAt(splicedRoute, spliceStretches.find((stretch) => stretch.focused)?.replaced ?? null),
    [splicedRoute, spliceStretches],
  );
  const routeNameTag = useRouteNameTag(
    mapRef,
    ride === null ? (spliceTagAt ?? side?.middle ?? null) : null,
    selectedRouteName,
  );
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
    // 小窓の虫眼鏡は「地図の中心に表示」なので、見えていても真ん中へ動かす。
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
    // 規制のタブを見せる道は、規制を取り終えてから寄せる（印の所を知ってから）。
    reveal: reveal && !(popupTab === REGULATION_TAB && roadInspection.isFetching),
    onRevealed: revealed,
    onMakeRoom: focus,
    locked: tapsLocked,
  });

  // 操作の手続きが呼ぶ寄せる口。寄せるのは、命じた操作の更新を描き切ってから（同じ操作のあとの更新が板・窓・帯を替え、避ける覆いと
  // 寄せる先が替わる）。命令は列に積み、地図を描き直す更新を1つ頼む。同じ手続きの中の更新は React が1回にまとめて描くので、
  // 描き切った後（下の`useLayoutEffect`）に列を寄せ切る。いまの値は`latest`から読む。
  const pendingMoves = useRef<((map: MapLibreMap) => void)[]>([]);
  const [moveRequests, requestMove] = useReducer((count: number) => count + 1, 0);
  useLayoutEffect(() => {
    const moves = pendingMoves.current.splice(0);
    const map = mapRef.current;
    if (map) for (const move of moves) move(map);
  }, [moveRequests]);
  useImperativeHandle(cameraRef, () => {
    const afterOperation = (move: (map: MapLibreMap) => void) => {
      pendingMoves.current.push(move);
      requestMove();
    };
    return {
      showPoint: (point, evenIfVisible = false) => afterOperation((map) => revealPoint(map, point, evenIfVisible)),
      showRoute: (path, fill) =>
        afterOperation((map) => {
          if (latest.current.ride?.following) return;
          if (fill) fitPaths(map, [path]);
          else revealPath(map, path);
        }),
      showSection: () =>
        afterOperation(() => {
          const path = latest.current.selectedSectionPath;
          if (path !== null) focus(path);
        }),
      showSplice: () =>
        afterOperation((map) => {
          const stretches = latest.current.spliceStretches;
          if (stretches.length === 0) return;
          // 選んでいる組があればその組へ、無ければ全部の入れ替え先へ寄せる。
          const focused = stretches.filter((stretch) => stretch.focused);
          fitPaths(
            map,
            (focused.length > 0 ? focused : stretches).flatMap((stretch) => [stretch.coordinates, stretch.replaced]),
            mapDisplay.route.spliceFitMaxZoom,
          );
        }),
      zoomTo: (zoom) => afterOperation((map) => map.easeTo({ zoom })),
    };
  }, [focus]);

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
      <MapNavigationControl
        bearing={mapBearing}
        onZoomIn={() => mapRef.current?.zoomIn()}
        onZoomOut={() => mapRef.current?.zoomOut()}
        onBearingChange={(bearing) => mapRef.current?.setBearing(bearing)}
        onResetNorth={() => mapRef.current?.easeTo({ bearing: 0 })}
        linked={compassLinked}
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
      <MapLoadStatus loading={initialTilesLoading} failed={styleLoadFailed} />
      {popupContent}
      {markerContents}
      {turnMarkContent}
      {popupMarkContents}
      {routeNameTag}
      {bandEditor.controls}
    </div>
  );
}
