"use client";

import { useRef, useState } from "react";
import FirstVisitIntro, { type useFirstVisitIntro } from "@/components/FirstVisitIntro/FirstVisitIntro";
import UsageGuide from "@/components/UsageGuide/UsageGuide";
import UsageTooltip from "@/components/UsageGuide/UsageTooltip";
import { cardVariants } from "@/components/ui/Card/Card";
import RideConditionBar, { type RideConditionBarProps } from "@/features/conditions/RideConditionBar/RideConditionBar";
import { DepartureReadout } from "@/features/conditions/RideConditionBar/DepartureReadout";
import LensControl from "@/features/map/LensControl/LensControl";
import LocateButton from "@/features/map/LocateButton/LocateButton";
import MapOverlayControls from "@/features/map/MapOverlayControls/MapOverlayControls";
import MapOverview from "@/features/map/MapOverview/MapOverview";
import { anyWeatherShown, overviewShown } from "@/features/map/MapOverview/overview";
import MapView from "@/features/map/MapView/MapView";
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
import { placeOnMapUsage, pointTitle } from "@/features/route/pointNames";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import type { useLocation } from "@/hooks/useLocation";
import { FIT_NATURAL_ATTRIBUTE, useCramped } from "@/hooks/useCramped";
import { cn } from "@/lib/cn";
import { mapOverlayEdge } from "@/lib/mapOverlayEdges";
import type { Coordinates } from "@/types/route";
import type { useRideGuidance } from "./useRideGuidance";

interface HomeMapPaneProps {
  route: ReturnType<typeof useRoutePlanner>;
  conditions: GenerationConditionsState;
  place: ReturnType<typeof useLocation>;
  riding: ReturnType<typeof useRideMode>;
  guidance: ReturnType<typeof useRideGuidance>;
  /** 出発時刻と巡航速度（PC だけ地図の右の列に出す。スマホは板の旅程の札が持つ）。 */
  rideConditions: RideConditionBarProps;
  mapView: ReturnType<typeof useMapView>;
  profileLayers: ProfileLayerSelection;
  /** 走行中に、選んだ候補の上の距離を通る見込みの時刻（ms）を返す関数（走行の帯の到着予想と同じもの）。無ければnull。 */
  rideArrivalClock: ((km: number) => number) | null;
  tapMode: MapTapMode;
  /** 地図に出した一時の選択（選んだ区間・小窓）の持ち主のパネル。 */
  selectionOwner: string | null;
  /** 地図を寄せる地点（住所の検索で置いた地点・取り直した現在地）。 */
  focusPoint: Coordinates | null;
  onFocusPoint: (point: Coordinates) => void;
  isMobile: boolean;
  /** スマホで地図の下の板を中の段へ広げているか。 */
  sheetExpanded: boolean;
  usageGuideActive: boolean;
  onUsageGuideEnd: () => void;
  firstVisitIntro: ReturnType<typeof useFirstVisitIntro>;
  rideKeep: RideKeep;
}

/** 地図と、地図の上に重ねる操作。 */
export default function HomeMapPane({
  route,
  conditions,
  place,
  riding,
  guidance,
  rideConditions,
  mapView,
  profileLayers,
  rideArrivalClock,
  tapMode,
  selectionOwner,
  focusPoint,
  onFocusPoint,
  isMobile,
  sheetExpanded,
  usageGuideActive,
  onUsageGuideEnd,
  firstVisitIntro,
  rideKeep,
}: HomeMapPaneProps) {
  const costCatalog = useCostAxisCatalog();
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
  // 区間の小窓に値を出す、グラフで選んでいる層。
  const chosenLayers = useChosenProfileLayers(profileLayers.ids).chosen;
  // スマホで目的地へ向かうのに目的地が無い間、地図をタップすると目的地が置かれることを、板のすぐ上の地図で知らせる。
  const destinationHint =
    isMobile &&
    tapMode === "points" &&
    conditions.destination === null &&
    conditions.selectedPoint.role === "destination";
  const paneRef = useRef<HTMLDivElement>(null);
  const { viewport } = mapView;
  const weatherShown = anyWeatherShown(mapView.look.dynamicWeather);
  // 時刻で変わる情報（気象の層・出発時刻で塗る負荷の色分け）を地図に出している間。
  const timedShown = weatherShown || mapView.lensConditions.includes("at");
  const overview =
    viewport !== null &&
    overviewShown({
      weatherShown,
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
        rideConditions={mapView.wayConditions}
        compassLinked={mapView.lensConditions.includes("bearing_deg")}
        costPreference={mapView.costPreference}
        selectedRouteSegment={results.selectedRouteSegment}
        routeFocus={results.routeFocus}
        onRouteSegmentSelect={results.selectSegment}
        segmentFocus={results.segmentFocus}
        onSegmentOutsideChange={results.setSegmentOutsideMap}
        // 選んでいる区間の小窓（道のりのグラフの表示の断面）。
        segmentDetail={
          selection !== null && selected !== null ? <SegmentDetail selection={selection} layers={chosenLayers} /> : null
        }
        onRouteSelect={results.selectRoute}
        waypoints={conditions.waypoints}
        destination={conditions.destination}
        tapMode={tapMode}
        selectionOwner={selectionOwner}
        onPointPlace={conditions.placeAtSelected}
        onPointSelect={conditions.selectPoint}
        onOriginMove={place.setManualLocation}
        onWaypointMove={conditions.moveWaypoint}
        onDestinationMove={conditions.setDestination}
        focusPoint={focusPoint}
        // 出発地のピンが現在地にあるときは、ピンが現在地を示すので点を重ねない。
        here={place.originAtHere ? null : place.here}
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
        {streetViewAim !== null && <StreetViewAimBar aim={streetViewAim} onEnd={() => setStreetViewAim(null)} />}
        {upcomingTurn !== null && (
          <TurnCard direction={upcomingTurn.direction} distanceM={upcomingTurn.distanceM} shape={upcomingTurn.shape} />
        )}
        {navigating && <div ref={setRideNoticeHost} className="empty:hidden" />}
      </div>
      {/* 上端の段の中央に「負荷の色分け」を置く。走行中も、ルートの線と道の色が何かを示すため同じ大きさで出す。
          左右の余白は、右の縦の列を両側で避ける幅（中央に置くため。左上の「地図に表示する情報」は列と同じ幅なので、これで避けられる）。
          「地図に表示する情報」の横に収まらない間（`hooks/useCramped.ts: useCramped`）は、「地図に表示する情報」の下の段へ下げ、余白は変えずに箱を左へずらして左端を「地図に表示する情報」の左端にそろえる（余白のクラスを上書きしない）。 */}
      <div
        {...mapOverlayEdge("top")}
        ref={lensRowRef}
        className="group/fit pointer-events-none absolute inset-x-0 top-3 z-(--z-map-control) flex justify-center px-[calc(var(--map-ctrl-margin)_+_var(--map-ctrl-column-width)_+_var(--space-2))]"
      >
        <div
          className="flex min-w-0 justify-center group-data-[cramped=true]/fit:mt-[calc(var(--map-ctrl-button-size)_+_0.5rem)] group-data-[cramped=true]/fit:mr-auto group-data-[cramped=true]/fit:-ml-[calc(var(--map-ctrl-margin)_+_var(--map-ctrl-column-width)_+_var(--space-2)_-_0.75rem)]"
          {...{ [FIT_NATURAL_ATTRIBUTE]: "" }}
        >
          <LensControl {...mapView.lensControl} />
        </div>
      </div>
      {/* 全体図は左下に置く。スマホでは地図の下の板の上へ上げ、目的地を置く案内をその上の中央に積む（重ねない）。走行中は、下の道のりのグラフ等の上へ積む。 */}
      {!navigating && (overview !== null || destinationHint) && (
        <div
          {...mapOverlayEdge("bottom")}
          className={cn(
            "pointer-events-none absolute inset-x-3 z-(--z-map-control) flex flex-col items-start gap-2",
            isMobile ? "bottom-[calc(var(--mobile-sheet-height,0px)_+_0.75rem)]" : "bottom-3",
          )}
        >
          {destinationHint && (
            <p
              role="status"
              className={cn(cardVariants({ variant: "float" }), "text-body self-center px-3 py-2 text-center")}
            >
              {placeOnMapUsage(pointTitle({ role: "destination" }))}
            </p>
          )}
          {overview}
        </div>
      )}
      {/* 案内を終えた走りを送った結果のカードは、初回の案内と同じ所に出し、出している間は初回の案内を出さない。 */}
      {!navigating &&
        (rideKeep.step !== "hidden" ? (
          <RideKeepCard rideKeep={rideKeep} />
        ) : (
          <FirstVisitIntro
            shown={firstVisitIntro.shown}
            onClose={firstVisitIntro.close}
            originLocateFailed={place.locationFailure !== null}
          />
        ))}

      {usageGuideActive ? <UsageGuide onEnd={onUsageGuideEnd} /> : <UsageTooltip />}

      {/* PC では走行条件（出発時刻・巡航速度）を地図の拡大・縮小と方位磁針の列の直下に積む。出発時刻は気象レイヤーの表示時刻と同じもの。
        スマホでは、時刻で変わる情報を出している間だけ、その時刻を読むだけの表示を同じ所に出す。
        その下へ現在地と走行モード（走行中はその下にロック）を続ける。 */}
      <div
        {...mapOverlayEdge("right")}
        className={cn(
          "pointer-events-none absolute right-(--map-ctrl-margin) z-(--z-map-control) flex flex-col items-end gap-(--map-ctrl-stack-gap)",
          navigating ? "top-(--map-ctrl-ride-stack-top)" : "top-(--map-ctrl-stack-top)",
        )}
      >
        {!navigating && (
          <>
            {!isMobile ? (
              <RideConditionBar {...rideConditions} />
            ) : (
              timedShown && <DepartureReadout departureTime={rideConditions.departureTime} />
            )}
            <LocateButton
              locating={place.locating}
              error={place.locateError}
              onLocate={() => place.locateMe(onFocusPoint)}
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
                facts={profile.facts.axes}
                scaleKm={profile.distance_km}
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
