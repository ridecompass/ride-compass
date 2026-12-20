"use client";

import { type ReactNode, useRef, useState } from "react";
import { Pencil } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button, MapCtrlLabel } from "@/components/ui/Button/Button";
import FirstVisitIntro, { type useFirstVisitIntro } from "@/components/FirstVisitIntro/FirstVisitIntro";
import UsageGuide from "@/components/UsageGuide/UsageGuide";
import LensControl from "@/features/map/LensControl/LensControl";
import LocateButton from "@/features/map/LocateButton/LocateButton";
import MapOverlayControls from "@/features/map/MapOverlayControls/MapOverlayControls";
import MapOverview from "@/features/map/MapOverview/MapOverview";
import { anyWeatherShown, overviewShown } from "@/features/map/MapOverview/overview";
import MapView from "@/features/map/MapView/MapView";
import type { PointFocus } from "@/features/map/MapView/mapCamera";
import type { MapTapMode } from "@/features/map/MapView/mapTapHits";
import { initialAim, type PlacedAim } from "@/features/map/StreetViewAim/streetViewAim";
import { StreetViewAimBar, StreetViewAimButton } from "@/features/map/StreetViewAim/StreetViewAimControls";
import type { useMapView } from "@/features/map/view/useMapView";
import RideBottom from "@/features/ride/RideBottom/RideBottom";
import RideDarkScreen, { RideDarkScreenButton } from "@/features/ride/RideDarkScreen/RideDarkScreen";
import RideLockButton from "@/features/ride/RideLockButton/RideLockButton";
import RideKeepCard from "@/features/ride/RideKeepCard/RideKeepCard";
import RideModeButton from "@/features/ride/RideModeButton/RideModeButton";
import RideVoiceButton from "@/features/ride/RideVoiceButton/RideVoiceButton";
import TurnCard from "@/features/ride/TurnCard/TurnCard";
import type { RideKeep } from "@/features/ride/useRideKeep";
import type { useRideMode } from "@/features/ride/useRideMode";
import RouteProfile from "@/features/route/RouteProfile/RouteProfile";
import { useChosenProfileLayers, type ProfileLayerSelection } from "@/features/route/RouteProfile/useProfileLayers";
import SegmentDetail from "@/features/route/SegmentDetail/SegmentDetail";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import type { useRoutePlanner } from "@/features/route/useRoutePlanner";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import type { useLocation } from "@/hooks/useLocation";
import { FIT_NATURAL_ATTRIBUTE, useCramped } from "@/hooks/useCramped";
import { useMapOverlayEdge } from "@/hooks/useMapOverlayEdge";
import { cn } from "@/lib/cn";
import type { Coordinates, PlaceCandidate, SpotPlacement, SpotState } from "@/types/route";
import { usePlaceAreas } from "@/features/route/usePlaceAreas";
import type { useRideGuidance } from "./useRideGuidance";

interface HomeMapPaneProps {
  route: ReturnType<typeof useRoutePlanner>;
  conditions: GenerationConditionsState;
  place: ReturnType<typeof useLocation>;
  riding: ReturnType<typeof useRideMode>;
  guidance: ReturnType<typeof useRideGuidance>;
  mapView: ReturnType<typeof useMapView>;
  profileLayers: ProfileLayerSelection;
  /** 走行中に、選んだ候補の上の距離を通る見込みの時刻（ms）を返す関数（走行の帯の到着予想と同じもの）。無ければnull。 */
  rideArrivalClock: ((km: number) => number) | null;
  tapMode: MapTapMode;
  /** 地図に地点のピンと走りたい所の帯を出すか。 */
  routeMarksShown: boolean;
  /** 地図に出した一時の選択（選んだ区間・小窓）の持ち主のパネル。 */
  selectionOwner: string | null;
  /** 地図に見せる地点（住所の検索で置いた地点・取り直した現在地）。 */
  focusPoint: PointFocus | null;
  onFocusPoint: (focus: PointFocus) => void;
  isMobile: boolean;
  /** スマホで地図の下の板を開いているか。 */
  sheetExpanded: boolean;
  /** 地図でルートの区間を押して選んだ。 */
  onRouteSegmentPick: () => void;
  usageGuideActive: boolean;
  onUsageGuideEnd: () => void;
  firstVisitIntro: ReturnType<typeof useFirstVisitIntro>;
  rideKeep: RideKeep;
  /** 地図の小窓のボタンで、押した所を出発地・経由地・目的地に置く・保存する。 */
  onSpotPlace: (at: Coordinates, name: string | null, as: SpotPlacement) => void;
  /** 押した所`at`の、小窓のボタンが要る状態（保存しているか・経由地をまだ足せないか）。 */
  spotState: (at: Coordinates) => SpotState;
  /** ピンをつかんで動かしたあと。 */
  onPointMove: () => void;
  /** 地図の左上の段に積む札（スマホで、詳細設定の道路の「地図に表示」で地図へ出た間）。 */
  mapNotice: ReactNode;
}

/** 地図と、地図の上に重ねる操作。 */
export default function HomeMapPane({
  route,
  conditions,
  place,
  riding,
  guidance,
  mapView,
  profileLayers,
  rideArrivalClock,
  tapMode,
  routeMarksShown,
  selectionOwner,
  focusPoint,
  onFocusPoint,
  isMobile,
  sheetExpanded,
  onRouteSegmentPick,
  usageGuideActive,
  onUsageGuideEnd,
  firstVisitIntro,
  rideKeep,
  onSpotPlace,
  spotState,
  onPointMove,
  mapNotice,
}: HomeMapPaneProps) {
  const costCatalog = useCostAxisCatalog();
  const tBand = useTranslations("map.band");
  const mapOverlayEdge = useMapOverlayEdge();
  const { results, splice } = route;
  const { progress, upcomingTurn, voice, remaining } = guidance;
  const navigating = riding.status !== "off";
  // ほぼ黒の画面を出しているか。入るのは音声案内を入れている間だけで、出したあとは音声案内を切っても出したまま。案内を終えると閉じる。
  const [dark, setDark] = useState(false);
  const [rideNoticeHost, setRideNoticeHost] = useState<HTMLDivElement | null>(null);
  if (!navigating && dark) setDark(false);
  // Street View を開く地点と向きの矢印。走り出したらしまう（右の列の出すボタンは、走っていない間だけ出す）。
  const [streetViewAim, setStreetViewAim] = useState<PlacedAim | null>(null);
  // 「負荷の色分け」が「地図に表示する情報」の横に収まらない間は、下の段へ下げる。
  const lensRowRef = useCramped<HTMLDivElement>();
  if (navigating && streetViewAim !== null) setStreetViewAim(null);
  const selected = results.selectedCandidate;
  const selection = results.selectedRouteSegment;
  // 走行中の道のりのグラフ（候補が無ければ出さない。結果の図と同じくなぞると地点を選び、地図にその区間の小窓を出す）。
  const profile = selected !== null && selected.segments.length > 0 ? selected : null;
  // 区間の小窓の「道路」のタブが組む、グラフに重ねられる層の全部（グラフで選んでいるかによらない）。
  const segmentLayers = useChosenProfileLayers(profileLayers).available;
  const paneRef = useRef<HTMLDivElement>(null);
  const { viewport } = mapView;
  const overview =
    viewport !== null &&
    overviewShown({
      weatherShown: anyWeatherShown(mapView.look.dynamicWeather),
      zoom: viewport.zoom,
      sheetExpanded,
    }) ? (
      <MapOverview
        viewport={viewport}
        dynamicWeather={mapView.look.dynamicWeather}
        theme={mapView.look.mapTheme}
        paneRef={paneRef}
      />
    ) : null;

  return (
    <div ref={paneRef} className="app-map-pane relative min-h-0 flex-1">
      <MapView
        routes={route.mapRoutes}
        {...splice.map}
        selectedRouteId={results.selectedRouteId}
        selectedRouteName={results.selectedRouteId === null ? null : results.nameOf(results.selectedRouteId)}
        location={place.location}
        locationSource={place.locationSource}
        look={mapView.look}
        compassLinked={mapView.lensConditions.includes("bearing_deg")}
        selectedRouteSegment={results.selectedRouteSegment}
        routeFocus={results.routeFocus}
        onRouteSegmentSelect={(segment) => {
          results.selectSegment(segment);
          if (segment !== null) onRouteSegmentPick();
        }}
        segmentFocus={results.segmentFocus}
        onSegmentOutsideChange={results.setSegmentOutsideMap}
        // 選んでいる区間の小窓（道のりのグラフの表示の断面）。
        segmentDetail={
          selection !== null && selected !== null ? (
            <SegmentDetail segment={selection.segment} layers={segmentLayers} />
          ) : null
        }
        // 押した所の地点の小窓の題: 探して置いた地点のピンならその名前、ほかは辺り。
        spotArea={(at, render) => <PlaceAreaOf at={at} found={conditions.foundAt(at)} render={render} />}
        // 押した道の小窓の中身（区間の小窓と同じ部品で、道の事実だけを描く）。
        roadSection={(section, label, lead, facts) => (
          <SegmentDetail segment={section} layers={segmentLayers} label={label} facts={facts}>
            {lead}
          </SegmentDetail>
        )}
        onRouteSelect={results.selectRoute}
        waypoints={conditions.waypoints}
        bandEditing={{
          bands: conditions.bands,
          drawing: conditions.drawing,
          onDrawn: conditions.addBand,
          onUndo: conditions.undoBand,
          onClear: conditions.clearBands,
          onFinish: () => conditions.setDrawing(false),
          onReverse: conditions.reverseBand,
          onRemove: conditions.removeBand,
        }}
        destination={conditions.destination}
        tapMode={tapMode}
        routeMarksShown={routeMarksShown}
        selectionOwner={selectionOwner}
        onSpotPlace={onSpotPlace}
        spotState={spotState}
        onOriginMove={(point) => {
          place.setManualLocation(point);
          onPointMove();
        }}
        onWaypointMove={(index, point) => {
          conditions.moveWaypoint(index, point);
          onPointMove();
        }}
        onDestinationMove={(point) => {
          conditions.setDestination(point);
          onPointMove();
        }}
        focusPoint={focusPoint}
        zoomFocus={mapView.zoomFocus}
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
        <MapOverlayControls {...mapView.overlayControls} />
        {mapNotice}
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
      {/* 上端の段の中央に「負荷の色分け」を置く。走行中も、ルートの線と道の色が何かを示すため同じ大きさで出し、ロックの間は押せない。
          左右の余白は、右の縦の列を両側で避ける幅（中央に置くため。左上の「地図に表示する情報」は列と同じ幅なので、これで避けられる）。
          「地図に表示する情報」の横に収まらない間（`hooks/useCramped.ts: useCramped`）は、「地図に表示する情報」の下の段へ下げ、余白は変えずに箱を左へずらして左端を「地図に表示する情報」の左端にそろえる（余白のクラスを上書きしない）。 */}
      <div
        {...mapOverlayEdge("top")}
        ref={lensRowRef}
        className="group/fit pointer-events-none absolute inset-x-0 top-(--map-top-left-inset) z-(--z-map-control) flex justify-center px-(--map-top-center-side)"
      >
        <div
          className="flex min-w-0 justify-center group-data-[cramped=true]/fit:mt-[calc(var(--map-top-left-second)_-_var(--map-top-left-inset))] group-data-[cramped=true]/fit:mr-auto group-data-[cramped=true]/fit:-ml-[calc(var(--map-top-center-side)_-_var(--map-top-left-inset))]"
          {...{ [FIT_NATURAL_ATTRIBUTE]: "" }}
          inert={riding.locked}
        >
          <LensControl {...mapView.lensControl} />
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
      {/* 案内を終えた走りを送った結果のカードは、走行中のほかは初回の案内と同じ所に出し、出している間は初回の案内を出さない。
          初回の案内は走行中も出す。 */}
      {!navigating && rideKeep.step !== "hidden" ? (
        <RideKeepCard rideKeep={rideKeep} />
      ) : (
        <FirstVisitIntro
          shown={firstVisitIntro.shown}
          onClose={firstVisitIntro.close}
          originLocateFailed={place.locationFailure !== null}
        />
      )}

      {usageGuideActive && <UsageGuide onEnd={onUsageGuideEnd} />}

      {/* 地図の拡大・縮小と方位磁針の列の直下に、現在地と走行モード（走行中はその下にロック）を積む。 */}
      <div
        {...mapOverlayEdge("right")}
        className={cn(
          "pointer-events-none absolute right-(--map-ctrl-margin) z-(--z-map-control) flex flex-col gap-(--map-ctrl-stack-gap)",
          navigating ? "top-(--map-ctrl-ride-stack-top)" : "top-(--map-ctrl-stack-top)",
        )}
      >
        {/* 描いた道は次のルート生成にだけ効くので、地図のピンと同じく「ルート設定」を出している間だけ出す（走行中に出した板でも）。 */}
        {routeMarksShown && (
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
            <LocateButton
              locating={place.locating}
              error={place.locateError}
              onDismissError={place.dismissLocateError}
              onLocate={() => place.locateMe((point) => onFocusPoint({ point, evenIfVisible: true }))}
            />
            <StreetViewAimButton
              aiming={streetViewAim !== null}
              disabled={viewport === null}
              onToggle={() =>
                setStreetViewAim((shown) =>
                  shown !== null || viewport === null
                    ? null
                    : initialAim(viewport, (selected?.geometry.coordinates as [number, number][] | undefined) ?? null),
                )
              }
            />
          </>
        )}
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
        />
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
              <RouteProfile
                segments={profile.segments}
                catalog={costCatalog}
                penalty={profile.penalty}
                elevationGainM={profile.elevation_gain_m}
                lens={mapView.look.lens}
                mapTheme={mapView.look.mapTheme}
                progressKm={progress.km}
                waypointKms={profile.waypoint_distances_km}
                arrivalClock={rideArrivalClock}
                selected={results.selectedRouteSegment}
                onSelect={results.selectSegment}
                segmentOnMap={results.segmentOnMap}
                layers={profileLayers}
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
