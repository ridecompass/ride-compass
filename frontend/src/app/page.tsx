"use client";

import { DepartureChip, SpeedChip } from "@/features/conditions/RideConditionBar/RideConditionChips";
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import GenerationNotice from "@/features/route/GenerationNotice/GenerationNotice";
import { usePlaceLookup } from "@/features/route/PlaceSearch/usePlaceLookup";
import RouteForm from "@/features/route/RouteForm/RouteForm";
import { ClosedItinerary } from "@/features/route/RouteForm/Itinerary";
import RouteDetailsForm from "@/features/route/RouteForm/RouteDetailsForm";
import { useGenerationConditions } from "@/features/route/useGenerationConditions";
import { useSavedPlaces } from "@/features/route/useSavedPlaces";
import { placeAreaQuery } from "@/features/route/usePlaceAreas";
import { getQueryClient } from "@/lib/queryClient";
import { savedPlaceAt } from "@/features/route/savedPlaces";
import { waypointsFull } from "@/features/route/usePointPlacement";
import type { Coordinates, PinRole, PlaceCandidate, PointTarget, SpotPlacement } from "@/types/route";
import { pointCandidate } from "@/lib/placeCandidate";
import { translate } from "@/i18n/config";
import { useRoutePlanner } from "@/features/route/useRoutePlanner";
import { useClientConfig } from "@/hooks/useClientConfig";
import { CLIENT_TUNING_IDS, clientTuningValue } from "@/lib/clientConfig";
import { sendRideTracks } from "@/services/rideTrackApi";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useLocation } from "@/hooks/useLocation";
import { MapDrawingContext } from "@/hooks/useMapOverlayEdge";
import { useRideConditions } from "@/features/conditions/useRideConditions";
import { rideClock } from "@/features/ride/rideRemaining";
import { useRideMode } from "@/features/ride/useRideMode";
import { useRideWayConditions } from "@/features/ride/useRideWayConditions";
import type { CameraRequest } from "@/features/map/MapView/mapCamera";
import { useMapView } from "@/features/map/view/useMapView";
import { useFirstVisitIntro } from "@/components/FirstVisitIntro/FirstVisitIntro";
import HomeHeader from "./HomeHeader";
import HomeMapPane from "./HomeMapPane";
import { DesktopRoutePanels } from "./DesktopRoutePanels";
import { MobileRoutePanels } from "./MobileRoutePanels";
import { RoadsOnMapNotice } from "./MobileDetailsWindow";
import { MobileSpliceBar } from "@/features/route/RouteSplicePanel/RouteSplicePanel";
import { mapTapModeOf, usePagePanels } from "./usePagePanels";
import { useRideGuidance } from "./useRideGuidance";
import { countRideMetric } from "@/lib/rideMetrics";
import AccountGate from "@/features/account/AccountGate/AccountGate";
import { removeRetiredStoredValues } from "@/lib/safeStorage";

export default function Home() {
  useEffect(removeRetiredStoredValues, []);
  return <AccountGate>{(open) => <HomeMap open={open} />}</AccountGate>;
}

// `open` は、ログインと同意が済んだか。済むまで地図は最初の画面の後ろにあり、現在地を取りに行かない（許可を聞く窓を先に出さない）。
function HomeMap({ open }: { open: boolean }) {
  countRideMetric("pageRenders");
  const clientConfig = useClientConfig();
  // 地図を寄せる頼み。置くのは操作の手続きだけ（地点を置いた・候補を出した・押した・現在地が取れた等）。
  const [cameraRequest, showOnMap] = useState<CameraRequest | null>(null);
  // 走行モード（現在地を追い続けて地図を動かす）。走りとしてありえる速さの上限は、走行モデルの下りの最高速度。
  // 案内を終えた走りは、聞かず・知らせずに走行ログへ送る。
  // 走り出す・止めると、画面の枠（`panels`）が走りの間の顔へ・走る前の顔へ移る（知らせは操作のあとに届くので、枠はまだ作っていなくてよい）。
  const riding = useRideMode(clientTuningValue(clientConfig, CLIENT_TUNING_IDS.maxDescentKmh), {
    onBegin: () => panels.rideBegan(),
    onEnd: () => {
      sendRideTracks();
      panels.rideEnded();
    },
    // 休んだ・走り終えた位置を最後に取れた位置にする（走る前の位置へ戻さない）。
    onLeave: (last) => {
      if (last !== null) place.rememberHere(last);
    },
  });
  // 走行モードの間は、地図と予定ルートのプロファイルに集中する配置にする（地図の上の操作を出さず、パネルは帯の「ルート」で開く）。
  const navigating = riding.status !== "off";
  const ridePosition = riding.map?.position ?? null;
  const place = useLocation(ridePosition, open, (point) => showOnMap({ kind: "point", point }));
  const { location, originLocated, setManualLocation, resetOriginToCurrent } = place;
  const originManual = place.locationSource === "manual";

  // 生成の条件（「ルート設定」の入力）と走行条件。
  // 出発地を条件の側（地点の一覧・検索・地図の小窓）から置いたら、そこを見せる。地図の印を引きずって置いたときは、利用者が見ている所なので寄せない。
  const conditions = useGenerationConditions({
    onOriginPlace: (point) => {
      setManualLocation(point);
      showOnMap({ kind: "point", point });
    },
  });
  // 出発地が、探して置いたときの位置のままなら、その候補（名前を出す）。
  const originFound = originManual ? conditions.foundAt(location) : null;
  const ride = useRideConditions();
  const ridingWayConditions = useRideWayConditions(riding.map, ride.speedKmh);
  // 保存した地点（地点の検索の小窓で保存し、その小窓に出す）。
  const savedPlaces = useSavedPlaces();

  // 説明を見る状態（ヘッダーのメニューの「使い方を見る」で入る）。
  const [usageGuideActive, setUsageGuideActive] = useState(false);
  const firstVisitIntro = useFirstVisitIntro();

  // ルートを作る機能（結果・生成・区間の乗り換え）。画面の枠（`panels`）が候補の有無を読むので、枠より先に作る（結果の知らせは
  // 描画のあとの出来事で届くので、枠をまだ作っていなくてよい）。
  const route = useRoutePlanner({
    conditions,
    origin: location,
    originLocated,
    departure: ride.departure,
    assumedSpeedKmh: ride.speedKmh,
    onOutcome: (outcome) => panels.notifyRouteOutcome(outcome),
    told: {
      // 区間の選びが替わったら、前の選びで開いた地図の小窓を閉じる。
      onSegmentChange: () => panels.openPopup(null),
      onShowRoute: (path, fill) => showOnMap({ kind: "route", path, fill }),
      onShowSegment: () => showOnMap({ kind: "section" }),
    },
    onShowStretches: () => showOnMap({ kind: "splice" }),
    onOriginMissing: askOrigin,
  });
  const { results } = route;

  const isMobile = useIsMobile();
  const panels = usePagePanels({
    navigating,
    isMobile,
    hasRoutes: results.hasRoutes,
    splicePanel: route.splice.panel,
    // 地図で選んだ区間は効く区分に属すので、選び直したら外す（閉じる・畳むだけなら外さない）。
    onSwitch: () => results.selectSegment(null),
  });

  // 詳細設定の「道路」を見せる: 窓を開いて描き切ってから、道路の見出しへフォーカスを移す（直す所へ目と読み上げを移す）。
  const roadsHeadingRef = useRef<HTMLHeadingElement>(null);
  function showRoads(open: () => void) {
    flushSync(open);
    roadsHeadingRef.current?.focus();
  }

  // スマホで地図の下の板を開いているか。
  const sheetExpanded = isMobile && panels.panelsShown && panels.sheetLevel === "open";
  function openConditions() {
    panels.showRouteSettings("closed");
  }
  // スマホで走行中に隠している板は出さない（探す・置くとき、パネルの出し入れは利用者に任せる）。
  function showConditions() {
    if (isMobile && !panels.panelsShown) return;
    openConditions();
  }
  // 地点を置いたら、どの画面からでも「ルート設定」の条件へ移り、置いた地点を選んでその行を見せ、地図をそこへ寄せる（ピンを地図で
  // つかんで直すため。足した経由地は`conditions.placePoint`が選ぶ）。目的地は、周回なら目的地へ向かう形に替えてから置く。
  function placePoint(role: PinRole, at: Coordinates, spot: PlaceCandidate | null, waypointIndex: number | null) {
    if (role === "destination" && conditions.loop) conditions.switchShape(false);
    conditions.placePoint(role, at, spot, waypointIndex);
    // 出発地は、置いた知らせ（`onOriginPlace`）が見せる。
    if (role !== "origin") showOnMap({ kind: "point", point: at });
    showConditions();
  }
  // 探した・保存した地点を、地点の一覧の行`target`に置く。
  function placeAt(target: PointTarget, candidate: PlaceCandidate) {
    const at = { latitude: candidate.latitude, longitude: candidate.longitude };
    placePoint(target.role, at, candidate, target.role === "waypoint" ? target.index : null);
  }
  // 地図の小窓のボタンで置く。保存は、地点を変えずにこの端末に保存する（保存済みなら保存をやめる）。
  async function placeSpot(at: Coordinates, name: string | null, as: SpotPlacement) {
    if (as !== "save") return placePoint(as, at, name === null ? null : pointCandidate(at, name), null);
    const saved = savedPlaceAt(savedPlaces.places, at);
    if (saved !== null) return savedPlaces.remove(saved);
    // 辺りを添え、名前の無い所は辺りを名前にする（同じ名前の保存は置き換わるので、決まった名前で保存すると前の保存が消える）。
    const area = await getQueryClient()
      .fetchQuery(placeAreaQuery(at))
      .catch(() => null);
    savedPlaces.save(pointCandidate(at, name ?? area ?? translate("route.points.mapPlaced"), area));
  }
  // 出発地が仮の地点のまま「生成」を押したか。出発地が実際の位置になるまで、出発地の行を強調する。
  const [originAsked, setOriginAsked] = useState(false);
  // 出発地の行を「ルート設定」の条件に出して描き切り、その行へフォーカスを移す（直す所へ目と読み上げを移す。押すたびに移す）。
  const originRowRef = useRef<HTMLLIElement>(null);
  function askOrigin() {
    flushSync(() => {
      conditions.selectPoint({ role: "origin" });
      openConditions();
      setOriginAsked(true);
    });
    originRowRef.current?.focus();
  }

  const guidance = useRideGuidance({
    riding,
    results,
    appliedConditions: route.generation.appliedConditions,
    voiceOn: { on: panels.screen.ride.voice, onChange: (on) => panels.updateRide({ voice: on }) },
  });
  const generatedPreference = route.generation.generatedInput?.costPreference;
  // ルートを出している間は、そのルートを生成したときの値で地図も塗る（ルートの線と周りの道を同じ量にする）。
  const mapCostPreference = generatedPreference ?? conditions.costPreference;

  const mapView = useMapView({
    hasDetail: results.hasDetail,
    ride: ride.ride,
    riding: ridingWayConditions,
    now: ride.departure.now,
    costPreference: mapCostPreference,
    roadAvoidance: conditions.roadAvoidance,
    onOpenRoadSettings: () => showRoads(() => panels.showRouteSettings("open")),
    roadsOnMap: panels.roadsOnMap,
    onRoadsOnMapChange: (on) => panels.pressRoadsOnMap(on),
    onZoomTo: (zoom) => showOnMap({ kind: "zoom", zoom }),
  });

  // 地図は出発地を真ん中にして開くので、地図が範囲を知らせる前は出発地が真ん中。
  const placeLookup = usePlaceLookup(mapView.center ?? location);

  const tapMode = mapTapModeOf(panels.activePanel, route.splice.editingRoute !== null, conditions.drawing);

  // 出発時刻と巡航速度を変える札（旅程の出発地の行の札）。
  const rideConditionProps = {
    departureTime: ride.departure.at,
    onDepartureTimeChange: ride.departure.setAt,
    onDepartureNow: ride.departure.followNow,
    speedKmh: ride.speedKmh,
    onSpeedKmhChange: ride.setSpeedKmh,
    linkedDeparture: mapView.lensConditions.includes("at"),
    linkedSpeed: mapView.lensConditions.includes("speed_kmh"),
  };
  const rideChips = {
    departure: <DepartureChip ride={rideConditionProps} />,
    speed: <SpeedChip ride={rideConditionProps} />,
  };

  const routePanelsProps = {
    panels,
    isMobile,
    navigating,
    route,
    conditions,
    mapTheme: mapView.look.mapTheme,
    details: panels.details,
    onDetailsClose: () => panels.showDetails("closed"),
    conditionsBody: (
      <RouteForm
        conditions={conditions}
        generation={route.generation}
        onOpenDetails={() => panels.showDetails("open")}
        origin={location}
        originManual={originManual}
        originLocated={originLocated}
        originAtHere={place.originAtHere}
        originAsked={originAsked && !originLocated}
        originRowRef={originRowRef}
        onOriginReset={resetOriginToCurrent}
        originFound={originFound}
        here={place.here}
        lookup={placeLookup}
        onPlace={placeAt}
        savedPlaces={savedPlaces}
        ride={rideChips}
        // スマホの板の閉じた段の横の旅程の帯。経由地の丸を押すと、経由地の行を開いた段で見せる。
        closedItinerary={
          <ClosedItinerary
            ride={rideChips}
            conditions={conditions}
            originLocated={originLocated}
            onOpenWaypoints={() => {
              openConditions();
              panels.setSheetLevel("open");
            }}
          />
        }
      />
    ),
    detailsBody: (
      <RouteDetailsForm
        conditions={conditions}
        roadsHeadingRef={roadsHeadingRef}
        // 押したら、スマホは窓を閉じて板を閉じた段へ下げ、地図を広く見せる（地図の上の札から窓を開き直す）。
        roadsOnMap={{
          pressed: mapView.roadsOnMap.pressed,
          onPressedChange: (pressed) => {
            if (pressed && isMobile) {
              panels.showDetails("map");
              panels.setSheetLevel("closed");
            }
            mapView.roadsOnMap.onPressedChange(pressed);
          },
        }}
      />
    ),
    // 「走行開始」は、その候補を選んで走行モードを始める（走り始めると板は隠れる）。もう走っている間は
    // 出さない（選び直すと走行モードはそのまま新しい候補を追う）。
    onRide: navigating
      ? undefined
      : (routeId: string) => {
          const chosen = results.routes.find((candidate) => candidate.id === routeId);
          if (chosen) results.showRoute(chosen);
          riding.press();
        },
  };

  const plan = results.selectedCandidate;
  const progressKm = guidance.progress.km;
  const warningRoute = useMemo(() => {
    if (plan === null) return null;
    // 走行中は、最後に位置を受けた所からこの先を、受けた時刻から計画の時間で読む。
    const at =
      progressKm !== null && riding.fixedAtMs !== null ? { km: progressKm, fixedAtMs: riding.fixedAtMs } : null;
    const clock = rideClock(plan, at);
    return clock === null ? null : { segments: plan.segments, clock, fromKm: at?.km ?? 0 };
  }, [plan, progressKm, riding.fixedAtMs]);

  return (
    <MapDrawingContext value={conditions.drawing}>
      <div className="flex h-dvh flex-col">
        {/* 区間の入れ替えの間、スマホはページの上の帯を入れ替えの画面の帯に替え、地図を広く残す（専用の画面）。ページの上の帯は
          天気の取得等を持つので、外さずに隠す（付け直すと取り直す）。 */}
        {panels.spliceScreen && <MobileSpliceBar {...panels.spliceScreen} />}
        <div className={panels.spliceScreen ? "hidden" : "contents"}>
          <HomeHeader
            ride={
              navigating
                ? { remaining: guidance.remaining, offRoute: guidance.progress.offRoute, speedKmh: riding.speedKmh }
                : null
            }
            location={location}
            originLocated={originLocated}
            ridingAt={navigating ? ridePosition : null}
            warningRoute={warningRoute}
            locationFailure={place.locationFailure}
            mapBearingDeg={mapView.bearing}
            onRedrawMap={mapView.redrawMap}
            onStartUsageGuide={() => setUsageGuideActive(true)}
            onShowIntro={firstVisitIntro.reopen}
            panelsShown={panels.panelsShown}
            onToggleRidePanel={panels.toggleRidePanel}
          />
        </div>

        <div className="app-shell">
          <DesktopRoutePanels {...routePanelsProps} />
          <div className="flex min-w-0 flex-1 flex-col">
            <HomeMapPane
              route={route}
              conditions={conditions}
              place={place}
              riding={riding}
              guidance={guidance}
              mapView={mapView}
              rideArrivalClock={warningRoute?.clock ?? null}
              tapMode={tapMode}
              routeMarksShown={panels.routeMarksShown}
              panels={panels}
              camera={{ request: cameraRequest, show: showOnMap }}
              isMobile={isMobile}
              sheetExpanded={sheetExpanded}
              // スマホで候補の板を出している間は開いた段にし、押した区間を道のりのグラフで選んだ形で見せる。ほかの顔・板を出していない
              // 間は、覚えた段を変えない。
              onRouteSegmentPick={() => {
                if (isMobile && panels.panelsShown && panels.shownPanel === "routeOutcome")
                  panels.setSheetLevel("open");
              }}
              usageGuideActive={usageGuideActive}
              onUsageGuideEnd={() => setUsageGuideActive(false)}
              // 最初の画面の後ろでは、初回の案内を出さない（済んでから地図の上に出す）。
              firstVisitIntro={{ ...firstVisitIntro, shown: firstVisitIntro.shown && open }}
              onSpotPlace={placeSpot}
              spotState={(at) => ({
                saved: savedPlaceAt(savedPlaces.places, at) !== null,
                waypointsFull: waypointsFull(conditions.waypoints),
              })}
              onPointMove={showConditions}
              mapNotice={
                isMobile &&
                panels.details === "map" && (
                  <RoadsOnMapNotice
                    onOpen={() => showRoads(() => panels.showDetails("open"))}
                    onStop={() => panels.showDetails("closed")}
                  />
                )
              }
            />
          </div>
        </div>

        <MobileRoutePanels {...routePanelsProps} />
        <GenerationNotice
          notice={route.generation.outcome}
          hasRoutes={results.hasRoutes}
          onClose={route.generation.clearNotice}
        />
      </div>
    </MapDrawingContext>
  );
}
