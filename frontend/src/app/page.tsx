"use client";

import { DepartureChip, SpeedChip } from "@/features/conditions/RideConditionBar/RideConditionChips";
import { useEffect, useMemo, useRef, useState } from "react";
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
import { useIsMobile } from "@/hooks/useIsMobile";
import { useLocation } from "@/hooks/useLocation";
import { MapDrawingContext } from "@/hooks/useMapOverlayEdge";
import { useRideConditions } from "@/features/conditions/useRideConditions";
import { useProfileLayers } from "@/features/route/RouteProfile/useProfileLayers";
import { rideClock } from "@/features/ride/rideRemaining";
import { useRideKeep } from "@/features/ride/useRideKeep";
import { useRideMode } from "@/features/ride/useRideMode";
import { useRideWayConditions } from "@/features/ride/useRideWayConditions";
import type { PointFocus } from "@/features/map/MapView/mapCamera";
import { useMapView } from "@/features/map/view/useMapView";
import { useFirstVisitIntro } from "@/components/FirstVisitIntro/FirstVisitIntro";
import HomeHeader from "./HomeHeader";
import HomeMapPane from "./HomeMapPane";
import { DesktopRoutePanels } from "./DesktopRoutePanels";
import { MobileRoutePanels } from "./MobileRoutePanels";
import { RoadsOnMapNotice } from "./MobileDetailsWindow";
import type { DetailsShown } from "./RoutePanels";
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
  // 走行モード（現在地を追い続けて地図を動かす）。走りとしてありえる速さの上限は、走行モデルの下りの最高速度。
  // 案内を終えた走りは、聞かずに走行ログへ送る。
  const rideKeep = useRideKeep();
  const riding = useRideMode(clientTuningValue(clientConfig, CLIENT_TUNING_IDS.maxDescentKmh), rideKeep.send);
  // 走行モードの間は、地図と予定ルートのプロファイルに集中する配置にする（地図の上の操作を出さず、パネルは帯の「ルート」で開く）。
  const navigating = riding.status !== "off";
  const ridePosition = riding.map?.position ?? null;
  const place = useLocation(ridePosition, open);
  const { location, originLocated, setManualLocation, resetOriginToCurrent } = place;
  const originManual = place.locationSource === "manual";

  // 生成の条件（「ルート設定」の入力）と走行条件。
  const conditions = useGenerationConditions({ onOriginPlace: setManualLocation });
  // 出発地が、探して置いたときの位置のままなら、その候補（名前を出す）。
  const originFound = originManual ? conditions.foundAt(location) : null;
  // 地図を寄せる地点（住所の検索で置いた地点・取り直した現在地）。住所の検索で置くたびにそこへ寄せる（ピンを直すのは
  // 地図の上なので）。
  const [focusPoint, setFocusPoint] = useState<PointFocus | null>(null);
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
    onOriginMissing: askOrigin,
  });
  const { results } = route;

  const isMobile = useIsMobile();
  const panels = usePagePanels({
    navigating,
    isMobile,
    hasRoutes: results.hasRoutes,
    splicePanel: route.splice.panel,
  });

  const [details, setDetails] = useState<DetailsShown>("closed");
  // 詳細設定の「道路」を見せるよう求めた回数。「詳細設定」の区画から開くと0に戻す（窓を開き直しても道路へ送らない）。
  const [roadsAsks, setRoadsAsks] = useState(0);
  function showRoads() {
    setDetails("open");
    setRoadsAsks((asks) => asks + 1);
  }
  // 詳細設定は生成の前に決める設定なので、「ルート設定」の条件を出していない間（スマホの候補の顔・隠した板、PC の隠した左の列）は
  // 閉じる。地図に表示した道の色と地図の上の札も、閉じると外れる。
  const detailsReachable = isMobile
    ? panels.panelsShown && panels.shownPanel === "routeSettings"
    : panels.desktopPanels;
  if (details !== "closed" && !detailsReachable) setDetails("closed");

  // スマホで地図の下の板を開いているか。
  const sheetExpanded = isMobile && panels.panelsShown && panels.sheetLevel === "open";
  function openConditions() {
    setDetails("closed");
    panels.showRouteSettings();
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
    setFocusPoint({ point: at, evenIfVisible: false });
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
  // 出発地が仮の地点のまま「生成」を押した回数（押すたびに出発地の行へ寄せ直す）。出発地が実際の位置になったら0に戻す。
  const [originAsks, setOriginAsks] = useState(0);
  if (originLocated && originAsks !== 0) setOriginAsks(0);
  // 出発地の行を「ルート設定」の条件に出し、置き方へ導く。
  function askOrigin() {
    conditions.selectPoint({ role: "origin" });
    openConditions();
    setOriginAsks((asks) => asks + 1);
  }
  // 求めるたびに、出発地の行へフォーカスを移す（直す所へ目と読み上げを移す）。求めたときだけ移し、行を描き直した・
  // 出し直したときには移さない。
  const originRowRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (originAsks > 0) originRowRef.current?.focus();
  }, [originAsks]);

  const guidance = useRideGuidance({ riding, results, appliedConditions: route.generation.appliedConditions });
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
    onOpenRoadSettings: () => {
      showRoads();
      panels.showRouteSettings();
    },
    // スマホは窓か地図の上の札を出している間、PC は詳細設定の板を出している間。
    detailsShown: details !== "closed",
  });

  // 道のりのグラフに重ねるレイヤは、結果のパネルと走行中の図が同時に出ても1つの選択を共有する。
  const profileLayers = useProfileLayers(mapView.look.roadAvoidance);

  // 地図は出発地を真ん中にして開くので、地図が範囲を知らせる前は出発地が真ん中。
  const placeLookup = usePlaceLookup(mapView.center ?? location);

  const tapMode = mapTapModeOf(panels.activePanel, route.splice.editingRoute !== null, conditions.drawing);
  // 地図に出した一時の選択（選んだ区間・小窓）の持ち主。地図を押した意味は効いているパネルで決まるので、前に効いていたのと別の
  // パネルが効いたら（閉じてから別のパネルを開いたときも）、前のパネルで出した選択を外す。閉じるだけなら外さない（地図だけを
  // 見て、選んだ区間を小窓で読む）。
  const [mapSelectionOwner, setMapSelectionOwner] = useState(panels.activePanel);
  if (panels.activePanel !== null && panels.activePanel !== mapSelectionOwner) {
    setMapSelectionOwner(panels.activePanel);
    if (mapSelectionOwner !== null) results.selectSegment(null);
  }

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
    profileLayers,
    mapTheme: mapView.look.mapTheme,
    lens: mapView.look.lens,
    details,
    onDetailsClose: () => setDetails("closed"),
    conditionsBody: (
      <RouteForm
        conditions={conditions}
        generation={route.generation}
        onOpenDetails={() => {
          setDetails("open");
          setRoadsAsks(0);
        }}
        origin={location}
        originManual={originManual}
        originLocated={originLocated}
        originAtHere={place.originAtHere}
        originAsks={originAsks}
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
        roadsAsks={roadsAsks}
        // 押したら、スマホは窓を閉じて板を閉じた段へ下げ、地図を広く見せる（地図の上の札から窓を開き直す）。
        roadsOnMap={{
          pressed: mapView.roadsOnMap.pressed,
          onPressedChange: (pressed) => {
            if (pressed && isMobile) {
              setDetails("map");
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
          results.showRoute(routeId);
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
            onShowIntro={() => {
              rideKeep.close();
              firstVisitIntro.reopen();
            }}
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
              profileLayers={profileLayers}
              rideArrivalClock={warningRoute?.clock ?? null}
              tapMode={tapMode}
              routeMarksShown={panels.routeMarksShown}
              selectionOwner={mapSelectionOwner}
              focusPoint={focusPoint}
              onFocusPoint={setFocusPoint}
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
              rideKeep={rideKeep}
              onSpotPlace={placeSpot}
              spotState={(at) => ({
                saved: savedPlaceAt(savedPlaces.places, at) !== null,
                waypointsFull: waypointsFull(conditions.waypoints),
              })}
              onPointMove={showConditions}
              mapNotice={
                isMobile &&
                details === "map" && (
                  <RoadsOnMapNotice
                    onOpen={showRoads}
                    onStop={() => {
                      mapView.roadsOnMap.onPressedChange(false);
                      setDetails("closed");
                    }}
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
