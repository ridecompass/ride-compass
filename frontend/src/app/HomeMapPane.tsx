"use client";

import { type ReactNode, useMemo, useRef, useState } from "react";
import { Pencil } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button, MapCtrlLabel } from "@/components/ui/Button/Button";
import FirstVisitIntro, { type useFirstVisitIntro } from "@/components/FirstVisitIntro/FirstVisitIntro";
import { originMarkColor } from "@/components/PinMark/PinMark";
import UsageGuide from "@/components/UsageGuide/UsageGuide";
import LensControl from "@/features/map/LensControl/LensControl";
import LocateButton from "@/features/map/LocateButton/LocateButton";
import MapOverlayControls from "@/features/map/MapOverlayControls/MapOverlayControls";
import MapOverview from "@/features/map/MapOverview/MapOverview";
import { anyWeatherShown, overviewShown } from "@/features/map/MapOverview/overview";
import { pointPin, type MapPin } from "@/features/map/MapView/MapPin";
import MapView from "@/features/map/MapView/MapView";
import type { CameraRequest } from "@/features/map/MapView/mapCamera";
import type { MapTapMode } from "@/features/map/MapView/mapTapHits";
import { initialAim } from "@/features/map/StreetViewAim/streetViewAim";
import { StreetViewAimBar, StreetViewAimButton } from "@/features/map/StreetViewAim/StreetViewAimControls";
import type { bandDrawingOf, usePagePanels } from "./usePagePanels";
import { routeOnlyLook } from "@/features/map/view/mapLook";
import { useRouteEditLook } from "@/features/route/useRouteEditLook";
import { useRouteMarks } from "@/features/route/useRouteMarks";
import type { useMapView } from "@/features/map/view/useMapView";
import RideBottom from "@/features/ride/RideBottom/RideBottom";
import RideDarkScreen, { RideDarkScreenButton } from "@/features/ride/RideDarkScreen/RideDarkScreen";
import RideLockButton from "@/features/ride/RideLockButton/RideLockButton";
import RideModeButton from "@/features/ride/RideModeButton/RideModeButton";
import RideVoiceButton from "@/features/ride/RideVoiceButton/RideVoiceButton";
import TurnCard from "@/features/ride/TurnCard/TurnCard";
import type { useRideMode } from "@/features/ride/useRideMode";
import RouteProfileDisclosure from "@/features/route/RouteProfile/RouteProfileDisclosure";
import { profileLayers } from "@/features/route/RouteProfile/profileLayers";
import SegmentDetail from "@/features/route/SegmentDetail/SegmentDetail";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import type { useRoutePlanner } from "@/features/route/useRoutePlanner";
import { useClientConfig } from "@/hooks/useClientConfig";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import type { useLocation } from "@/hooks/useLocation";
import { FIT_NATURAL_ATTRIBUTE, useCramped } from "@/hooks/useCramped";
import { useMapOverlayEdge } from "@/hooks/useMapOverlayEdge";
import { useStoredState } from "@/hooks/useStoredState";
import { cn } from "@/lib/cn";
import type { Coordinates, PlaceCandidate, SpotPlacement, SpotState } from "@/types/route";
import { usePlaceAreas } from "@/features/route/usePlaceAreas";
import { isDrawnRoad } from "@/features/route/usePointPlacement";
import type { useRideGuidance } from "./useRideGuidance";

const RIDE_PROFILE_OPEN_STORAGE_KEY = "ridecompass:ride-profile-open";

interface HomeMapPaneProps {
  route: ReturnType<typeof useRoutePlanner>;
  conditions: GenerationConditionsState;
  place: ReturnType<typeof useLocation>;
  riding: ReturnType<typeof useRideMode>;
  guidance: ReturnType<typeof useRideGuidance>;
  mapView: ReturnType<typeof useMapView>;
  /** 走行中に、選んだ候補の上の距離を通る見込みの時刻（ms）を返す関数（走行の帯の到着予想と同じもの）。無ければnull。 */
  rideArrivalClock: ((km: number) => number) | null;
  tapMode: MapTapMode;
  /** 地図に地点のピンを出すか。 */
  routeMarksShown: boolean;
  /** 道指定で描く間か・描いたものを地図に出すか・地図から描く間に入れるか。 */
  bandDrawing: ReturnType<typeof bandDrawingOf>;
  /** ページの画面の状態（開いた小窓・Street View の矢印・走行中の黒い画面）と、それを変える操作。 */
  panels: ReturnType<typeof usePagePanels>;
  /** 寄せの頼みと、置く操作（ページが持つ）。 */
  camera: { request: CameraRequest | null; show: (request: CameraRequest) => void };
  isMobile: boolean;
  /** スマホで地図の下の板を開いているか。 */
  sheetExpanded: boolean;
  usageGuideActive: boolean;
  onUsageGuideEnd: () => void;
  firstVisitIntro: ReturnType<typeof useFirstVisitIntro>;
  /** 地図の小窓のボタンで、押した所を出発地・経由地・目的地に置く・保存する。 */
  onSpotPlace: (at: Coordinates, name: string | null, as: SpotPlacement) => void;
  /** 押した所`at`の、小窓のボタンが要る状態（保存しているか・経由地をまだ足せないか）。 */
  spotState: (at: Coordinates) => SpotState;
  /** ピンをつかんで動かしたあと。 */
  onPointMove: () => void;
}

/** 地図と、地図の上に重ねる操作。 */
export default function HomeMapPane({
  route,
  conditions,
  place,
  riding,
  guidance,
  mapView,
  rideArrivalClock,
  tapMode,
  routeMarksShown,
  bandDrawing,
  panels,
  camera,
  isMobile,
  sheetExpanded,
  usageGuideActive,
  onUsageGuideEnd,
  firstVisitIntro,
  onSpotPlace,
  spotState,
  onPointMove,
}: HomeMapPaneProps) {
  const costCatalog = useCostAxisCatalog();
  const tBand = useTranslations("map.band");
  const tRide = useTranslations("ride");
  const mapOverlayEdge = useMapOverlayEdge();
  const { results, edit } = route;
  const { progress, upcomingTurn, voice, remaining } = guidance;
  const navigating = riding.status !== "off";
  // ほぼ黒の画面を出しているか（走行中の画面）。入るのは音声案内を入れている間だけで、出したあとは音声案内を切っても出したまま。
  const dark = panels.screen.ride.dark;
  const setDark = (on: boolean) => panels.updateRide({ dark: on });
  const streetViewAim = panels.screen.aim;
  const setStreetViewAim = panels.placeAim;
  const [rideNoticeHost, setRideNoticeHost] = useState<HTMLDivElement | null>(null);
  // 「負荷の色分け」が「地図に表示する情報」の横に収まらない間は、下の段へ下げる。
  const lensRowRef = useCramped<HTMLDivElement>();
  const selected = results.selectedCandidate;
  const selection = results.selectedRouteSegment;
  // 走行中の道のりのグラフ（候補が無ければ出さない。結果の図と同じくなぞると地点を選び、地図にその区間の小窓を出す）。
  const profile = selected !== null && selected.segments.length > 0 ? selected : null;
  // 走りながら地図を広く見られるよう畳める。開け閉めは端末に覚える。
  const [profileOpen, setProfileOpen] = useStoredState(RIDE_PROFILE_OPEN_STORAGE_KEY, tRide("bottom.stored"), true);
  // 区間の小窓の「道路」のタブが組む、道の区分の層の全部。
  const roadLayers = useClientConfig().roadClasses.map_layers;
  const segmentLayers = useMemo(
    () => profileLayers(roadLayers, mapView.look.roadAvoidance),
    [roadLayers, mapView.look.roadAvoidance],
  );
  const paneRef = useRef<HTMLDivElement>(null);
  const { viewport } = mapView;
  const editing = edit.editingRoute !== null;
  // 端を置く番は、地図の押しで置ける間（編集の面を出している間）だけ。
  const placing = tapMode === "edit" ? edit.draw.edit.placing : null;
  const editLook = useRouteEditLook(edit.panel);
  // 走行中と、走りたい所を描いている間は、難所の印を出さない（描く指を印が受けてしまう）。
  const spotMarks = useRouteMarks(navigating || tapMode === "band" ? null : selected, {
    spots: selected?.hard_spots ?? [],
    focus: results.focusedSpots,
    onFocus: results.focusSpot,
  });
  const look = useMemo(() => (editing ? routeOnlyLook(mapView.look) : mapView.look), [editing, mapView.look]);
  const movedPoint = (place: (point: Coordinates) => void) => (point: Coordinates) => {
    place(point);
    onPointMove();
  };
  const conditionPins = (): MapPin[] => [
    {
      ...pointPin("origin", place.location, movedPoint(place.setManualLocation)),
      originColor: originMarkColor(place.locationSource !== "default"),
    },
    // 必ず通る道は、ピンでなく地図の道の線と始まりの札で出す。
    ...conditions.waypoints.flatMap((at, index) =>
      isDrawnRoad(at)
        ? []
        : [
            pointPin(
              "waypoint",
              at,
              movedPoint((point) => conditions.moveWaypoint(index, point)),
              index,
            ),
          ],
    ),
    ...(conditions.destination === null
      ? []
      : [pointPin("destination", conditions.destination, movedPoint(conditions.setDestination))]),
  ];
  const { places, onMove } = edit.draw.edit.waypoints;
  const editPins = (): MapPin[] => [
    ...edit.pins,
    ...edit.hints,
    ...places.map((at, index) => pointPin("waypoint", at, (point) => onMove(index, point), index)),
  ];
  const pins = editing ? editPins() : routeMarksShown ? conditionPins() : [];
  const overview =
    viewport !== null &&
    overviewShown({
      weatherShown: anyWeatherShown(look.dynamicWeather),
      zoom: viewport.zoom,
      sheetExpanded,
    }) ? (
      <MapOverview viewport={viewport} dynamicWeather={look.dynamicWeather} theme={look.mapTheme} paneRef={paneRef} />
    ) : null;

  return (
    <div ref={paneRef} className="app-map-pane relative min-h-0 flex-1">
      <MapView
        routes={route.mapRoutes}
        edit={editLook}
        marks={editLook ?? spotMarks}
        pins={pins}
        onEditRoutePress={edit.onRoutePress}
        selectedRouteId={results.selectedRouteId}
        selectedRouteName={results.selectedRouteId === null || editing ? null : results.nameOf(results.selectedRouteId)}
        location={place.location}
        look={look}
        selectedRouteSegment={results.selectedRouteSegment}
        onRouteSegmentSelect={results.selectSegment}
        onSegmentOutsideChange={results.setSegmentOutsideMap}
        // 選んでいる区間の小窓（道のりのグラフの表示の断面）。
        segmentDetail={
          selection !== null && selected !== null ? (
            <SegmentDetail segment={selection.segment} layers={segmentLayers} mapTheme={mapView.look.mapTheme} />
          ) : null
        }
        // 押した所の地点の小窓の題: 探して置いた地点のピンならその名前、ほかは辺り。
        spotArea={(at, render) => <PlaceAreaOf at={at} found={conditions.foundAt(at)} render={render} />}
        // 押した道の小窓の中身（区間の小窓と同じ部品で、道の事実だけを描く）。
        roadSection={(section, label, lead, facts) => (
          <SegmentDetail
            segment={section}
            layers={segmentLayers}
            mapTheme={mapView.look.mapTheme}
            label={label}
            facts={facts}
          >
            {lead}
          </SegmentDetail>
        )}
        onRouteSelect={results.selectRoute}
        bandEditing={
          editing
            ? { ...edit.draw, edit: { ...edit.draw.edit, placing } }
            : {
                bands: conditions.bands,
                drawing: bandDrawing.drawing,
                refused: false,
                ...conditions.bandEdits,
                ...(bandDrawing.enterable && { onStart: () => conditions.setDrawing(true) }),
                search: {
                  roads: route.roads,
                  canUndo: conditions.canUndoDrawn,
                  onUndo: conditions.undoDrawn,
                  onClear: conditions.clearDrawn,
                  onFinish: () => conditions.setDrawing(false),
                },
              }
        }
        tapMode={tapMode}
        routeMarksShown={routeMarksShown}
        bandsShown={bandDrawing.shown}
        popup={panels.screen.popup}
        onPopupChange={panels.openPopup}
        onSpotPlace={onSpotPlace}
        spotState={spotState}
        cameraRequest={camera.request}
        // 出発地のピンが現在地にあって出ているときは、ピンが現在地を示すので点を重ねない。
        here={place.originAtHere && routeMarksShown ? null : place.here}
        ride={riding.map}
        travelledKm={progress.km}
        turnPoint={upcomingTurn}
        streetViewAim={streetViewAim}
        onStreetViewAimChange={setStreetViewAim}
      />

      {/* 上端の段の左に「地図に表示する情報」（重ねる情報の一覧）と、走行中は次に曲がる所のカードと走行モードの知らせを縦に積む。どちらも走行中も出す
          （小さいので走りの邪魔にならず、走りながら重ねる情報を替えられる）。知らせを右の列から左へ伸ばすと、狭い幅でカードの距離を覆う。 */}
      <div
        {...mapOverlayEdge("top")}
        className="pointer-events-none absolute top-(--map-top-left-inset) left-(--map-top-left-inset) z-(--z-map-control) flex flex-col items-start gap-(--map-top-left-gap)"
      >
        {!editing && <MapOverlayControls {...mapView.overlayControls} />}
        {streetViewAim !== null && <StreetViewAimBar aim={streetViewAim} onEnd={() => setStreetViewAim(null)} />}
        {upcomingTurn !== null && (
          <TurnCard
            direction={upcomingTurn.direction}
            distanceM={upcomingTurn.distanceM}
            shape={upcomingTurn.shape}
            onFoot={upcomingTurn.onFoot}
          />
        )}
        {navigating && <div ref={setRideNoticeHost} className="empty:hidden" />}
      </div>
      {/* 上端の段の中央に「負荷の色分け」を置く。走行中も、ルートの線と道の色が何かを示すため同じ大きさで出し、ロックの間は押せない。ルート編集の間は出さない。
          左右の余白は、左上の「地図に表示する情報」と右の縦の列をそれぞれ避ける幅。
          「地図に表示する情報」の横に収まらない間（`hooks/useCramped.ts: useCramped`）は、「地図に表示する情報」の下の段へ下げ、余白は変えずに箱を左へずらして左端を「地図に表示する情報」の左端にそろえる（余白のクラスを上書きしない）。 */}
      <div
        {...mapOverlayEdge("top")}
        ref={lensRowRef}
        className="group/fit pointer-events-none absolute inset-x-0 top-(--map-top-left-inset) z-(--z-map-control) flex justify-center pr-(--map-top-center-right) pl-(--map-top-center-left)"
      >
        <div
          className="flex min-w-0 justify-center group-data-[cramped=true]/fit:mt-[calc(var(--map-top-left-second)_-_var(--map-top-left-inset))] group-data-[cramped=true]/fit:mr-auto group-data-[cramped=true]/fit:-ml-[calc(var(--map-top-center-left)_-_var(--map-top-left-inset))]"
          {...{ [FIT_NATURAL_ATTRIBUTE]: "" }}
          inert={riding.locked}
        >
          {!editing && <LensControl {...mapView.lensControl} />}
        </div>
      </div>
      {/* 全体図は左下に置く。スマホでは地図の下の板の上へ上げる。走行中は、下の道のりのグラフ等の上へ積む。 */}
      {!navigating && overview !== null && (
        <div
          {...mapOverlayEdge("bottom")}
          className={cn(
            "pointer-events-none absolute inset-x-3 z-(--z-map-control) flex flex-col items-start gap-2",
            isMobile ? "bottom-[calc(var(--mobile-sheet-height,0px)_+_0.75rem)]" : "bottom-3",
          )}
        >
          {overview}
        </div>
      )}
      {/* 初回の案内は走行中も出す。 */}
      <FirstVisitIntro
        shown={firstVisitIntro.shown}
        onClose={firstVisitIntro.close}
        originLocateFailed={place.locationFailure !== null}
      />

      {usageGuideActive && <UsageGuide onEnd={onUsageGuideEnd} />}

      {/* 地図の拡大・縮小と方位磁針の列の直下に、現在地と走行モード（走行中はその下にロック）を積む。 */}
      <div
        {...mapOverlayEdge("right")}
        className={cn(
          "pointer-events-none absolute right-(--map-ctrl-margin) z-(--z-map-control) flex flex-col gap-(--map-ctrl-stack-gap)",
          navigating ? "top-(--map-ctrl-ride-stack-top)" : "top-(--map-ctrl-stack-top)",
        )}
      >
        {bandDrawing.enterable && (
          <Button
            variant="mapCtrl"
            size="mapCtrl"
            aria-label={tBand("drawLabel")}
            title={tBand("drawLabel")}
            usage={tBand("drawUsage")}
            onClick={() => conditions.setDrawing(true)}
          >
            <Pencil />
            <MapCtrlLabel>{tBand("draw")}</MapCtrlLabel>
          </Button>
        )}
        {!navigating && (
          <>
            {/* ルート編集で端を置く番の間は、置けるものだけを出す。 */}
            {placing === null && (
              <LocateButton
                locating={place.locating}
                error={place.locateError}
                onDismissError={place.dismissLocateError}
                onLocate={() => place.locateMe((point) => camera.show({ kind: "point", point, evenIfVisible: true }))}
              />
            )}
            {!editing && (
              <StreetViewAimButton
                aiming={streetViewAim !== null}
                disabled={viewport === null}
                onToggle={() =>
                  setStreetViewAim(
                    streetViewAim !== null || viewport === null
                      ? null
                      : initialAim(
                          viewport,
                          (selected?.geometry.coordinates as [number, number][] | undefined) ?? null,
                        ),
                  )
                }
              />
            )}
          </>
        )}
        {/* 走行中は、編集していても走行を休む・終えられるようにする。 */}
        {(navigating || !editing) && (
          <RideModeButton
            status={riding.status}
            error={riding.error}
            onDismissError={riding.dismissError}
            screenWakeLock={riding.screenWakeLock}
            onRequestHeading={riding.requestHeadingAgain}
            onPress={riding.press}
            onRest={riding.rest}
            onResume={riding.resume}
            noticeHost={navigating ? rideNoticeHost : null}
            choosing={panels.screen.ride.menu}
            onChoosingChange={(menu) => panels.updateRide({ menu })}
            wakeNoticeClosed={panels.screen.ride.wakeNoticeClosed}
            onWakeNoticeClose={() => panels.updateRide({ wakeNoticeClosed: true })}
          />
        )}
        {navigating && <RideLockButton locked={riding.locked} onLock={riding.lock} onUnlock={riding.unlock} />}
        {voice.available && <RideVoiceButton on={voice.on} onToggle={voice.toggle} />}
        {voice.on && <RideDarkScreenButton onEnter={() => setDark(true)} />}
      </div>
      {dark && (
        <RideDarkScreen
          turn={upcomingTurn}
          offRoute={progress.offRoute}
          remainingKm={remaining?.remainingKm ?? null}
          voiceOn={voice.on}
          onVoiceToggle={voice.toggle}
          onExit={() => setDark(false)}
        />
      )}
      {navigating && (
        <RideBottom
          status={riding.status}
          offRoute={progress.offRoute}
          onResume={riding.resume}
          overview={overview}
          profile={
            profile !== null ? (
              <RouteProfileDisclosure
                open={profileOpen}
                onOpenChange={setProfileOpen}
                heading={null}
                segments={profile.segments}
                catalog={costCatalog}
                penalty={profile.penalty}
                elevationGainM={profile.elevation_gain_m}
                progressKm={progress.km}
                waypointKms={profile.waypoint_distances_km}
                arrivalClock={rideArrivalClock}
                selected={results.selectedRouteSegment}
                onSelect={results.selectSegment}
                segmentOnMap={results.segmentOnMap}
                riding
              />
            ) : null
          }
        />
      )}
    </div>
  );
}

/** 位置`at`の題を`render`へ渡して描く: 探して置いた地点`found`ならその名前、ほかは引いた辺り（引いている間・引けなければ null）。 */
function PlaceAreaOf({
  at,
  found,
  render,
}: {
  at: Coordinates;
  found: PlaceCandidate | null;
  render: (title: string | null) => ReactNode;
}) {
  const area = usePlaceAreas(found === null ? [at] : [])(at);
  return render(found?.name ?? area);
}
