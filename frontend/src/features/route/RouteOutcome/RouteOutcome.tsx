"use client";

import { useTranslations } from "next-intl";
import { Fragment, useLayoutEffect, useRef, useState } from "react";

import { SheetOpenContent } from "@/components/BottomSheet/BottomSheet";
import Disclosure, { DisclosureChevron } from "@/components/Disclosure/Disclosure";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import { RouteSpliceIcon } from "@/components/ui/icons/icons";
import { ChoiceCard, ChoiceCards, ChoiceCardsDivider } from "@/components/ui/ChoiceCards/ChoiceCards";
import { textVariants } from "@/components/ui/Text/Text";
import { useCostAxisCatalog, type CostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { cn } from "@/lib/cn";
import { windPreviousRunNotice } from "@/lib/previousRun";
import { costLensColorOf } from "@/lib/mapDisplay/costLensPaint";
import { NO_DATA_LEGEND_BAND } from "@/lib/mapDisplay/mapColorLegend";
import type { LensId } from "@/lib/mapDisplay/routeStyleModes";
import type { MapTheme } from "@/lib/mapTheme";
import { routeClock } from "@/lib/routeClock";
import { routeStretches } from "@/lib/routeDistance";
import RouteProfile from "@/features/route/RouteProfile/RouteProfile";
import { SectionOnMapButton } from "@/features/route/SegmentDetail/SegmentDetail";
import type { ProfileLayerSelection } from "@/features/route/RouteProfile/useProfileLayers";
import {
  CandidateCardFigures,
  CandidateMarkLegend,
  CandidateMarks,
  candidateMarks,
} from "@/features/route/RouteOutcome/CandidateCardFigures";
import { CandidateSortMenu } from "@/features/route/RouteOutcome/CandidateSortControl";
import {
  MissingTravelDataNotice,
  RecommendationReason,
  RideBandNote,
} from "@/features/route/RouteOutcome/CandidateFigureNotes";
import RouteSplicePanel from "@/features/route/RouteSplicePanel/RouteSplicePanel";
import EditDifference from "@/features/route/EditDifference/EditDifference";
import WarningText from "@/features/route/WarningText/WarningText";
import type { useRouteGeneration } from "@/features/route/useRouteGeneration";
import type { RouteResults } from "@/features/route/useRouteResults";
import type { SpliceSessionView } from "@/features/route/useSpliceSession";
import type { RouteCandidate } from "@/types/route";

type RouteGeneration = ReturnType<typeof useRouteGeneration>;

interface RouteOutcomeProps {
  results: RouteResults;
  /** 生成の進み方・目的地の補正。 */
  generation: Pick<RouteGeneration, "destinationCorrected" | "running" | "progressLabel">;
  splice: Pick<SpliceSessionView, "panel">;
  /** 道のりのグラフに重ねるレイヤの選択（走行中の図と共有する）。 */
  profileLayers: ProfileLayerSelection;
  /** 地図の地の明るさ。カードの帯と道のりのグラフの負荷の帯を、地図のルートの線と同じ色の組で塗る。 */
  mapTheme: MapTheme;
  /** 地図で選んでいる負荷の色分け（道のりのグラフの負荷の帯）。 */
  lens: LensId;
}

/** カードの下の帯の色。ルート全体の1kmあたりの負担（`penalty_seconds_per_km`）を、総合のレンズの段で示す。値が無ければ値なしの色。 */
function penaltyColorOf(catalog: CostAxisCatalog, ground: MapTheme): (route: RouteCandidate) => string {
  const colorOf = catalog.lenses === null ? null : costLensColorOf(catalog.lenses.totalLens, ground);
  return (route) => (colorOf === null ? NO_DATA_LEGEND_BAND.color : colorOf(route.penalty_seconds_per_km));
}

/**
 * 「ルートの候補」の中身（デスクトップの区分・モバイルの板の両方）: 生成前・生成中の案内、候補の一覧（横に並ぶカード）と
 * 選んだ候補の中身・地図で押した区間の詳細、デスクトップの編集中は区間の入れ替えの面（モバイルは専用の画面を出し、ここを通らない）。候補1本への操作は見出しの行が持つ
 * （`features/route/RouteCandidateActions/RouteCandidateActions.tsx`）。
 */
export default function RouteOutcome({
  results,
  generation,
  splice,
  profileLayers,
  mapTheme,
  lens,
}: RouteOutcomeProps) {
  const t = useTranslations("route");
  const costCatalog = useCostAxisCatalog();
  const { routes, selectedRouteId, reusedRouteId, sort } = results;
  // 選んだカードを一覧の見える範囲へ送る（地図や「元のルートを表示」で選び直したとき・乗り換えで作った経路と同じ道だったので
  // 選んだとき・並べ替えたとき）。送るのは一覧の横だけで、板やパネルを縦に動かさない（下の中身を読んでいる最中に上へ飛ばない）。
  const listRef = useRef<HTMLUListElement>(null);
  const selectedCardRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const list = listRef.current;
    const card = selectedCardRef.current;
    if (!list || !card) return;
    const listBox = list.getBoundingClientRect();
    const cardBox = card.getBoundingClientRect();
    // 右端は薄めた幅（一覧の右の余白）を除いた所までを見える範囲にする。
    const visibleRight = listBox.right - parseFloat(getComputedStyle(list).paddingRight || "0");
    if (cardBox.left < listBox.left) list.scrollLeft -= listBox.left - cardBox.left;
    else if (cardBox.right > visibleRight) list.scrollLeft += cardBox.right - visibleRight;
  }, [selectedRouteId, reusedRouteId, sort]);

  // 作っている間の進み方。候補が無い間も、並んだ候補を作り直している間も、編集の間も出す（押した手応えを結果の側でも見せる）。
  const progress = generation.running && (
    <p className={cn(textVariants({ variant: "hint" }), "m-0")}>{generation.progressLabel}</p>
  );
  // 候補が無い間（生成前・生成中）の案内。候補0件の理由と失敗は、ここでなく窓で知らせる。
  if (routes.length === 0) {
    return (
      progress || (
        <p className={textVariants({ variant: "hint" })}>
          <GuideText text={t("outcome.empty", { settings: t("settingsTabs.label"), generate: t("generate.name") })} />
        </p>
      )
    );
  }

  const { entries, nameOf } = results;
  const selectedRoute = results.shownCandidate;
  // 編集中は同じ場所が編集面になる（「ルート編集」という別の置き場を持たない）。元は1本に固定で、相手を
  // 選び直しても変わらない。
  if (splice.panel) {
    return (
      <>
        {progress}
        <RouteSplicePanel {...splice.panel} catalog={costCatalog} nameOf={nameOf} />
      </>
    );
  }

  // 候補のカードの1段で、カードを押すと候補を選ぶ。カードは所要時間と並べ方に合わせた値・印を持ち、開かずに見比べられる。カードの下に
  // 選んだ候補の詳細を置く。「走行開始」は見出しの行が持つ。
  const { distanceGoalKm } = results;
  const marksOf = candidateMarks(results.generated, distanceGoalKm);
  const penaltyColor = penaltyColorOf(costCatalog, mapTheme);
  const tabUsage = t("outcome.tabUsage", { marks: t("outcome.marks") });
  const windNotice = windPreviousRunNotice(
    routes.find((route) => route.wind_previous_run_from !== null)?.wind_previous_run_from,
  );

  return (
    <>
      {/* 閉じた板は、上の行と作っている間の進み方とカードだけを見せる。 */}
      {progress}
      <SheetOpenContent>
        {generation.destinationCorrected && <WarningText>{t("outcome.destinationCorrected")}</WarningText>}
        {windNotice !== null && <WarningText>{windNotice}</WarningText>}
        {reusedRouteId !== null && (
          <p className={cn(textVariants({ variant: "hint" }), "m-0")}>
            {t("outcome.reused", { name: nameOf(reusedRouteId) })}
          </p>
        )}
      </SheetOpenContent>
      <div className="flex flex-col gap-2">
        {/* 比べる相手がいる間だけ、並べ方のボタンと印の凡例を出す。 */}
        {results.generated.length > 1 && (
          <div className="-mb-2 flex flex-wrap items-center justify-between gap-x-2">
            <CandidateSortMenu
              sort={sort}
              onSort={results.setSort}
              distanceGoalKm={distanceGoalKm}
              kind={results.generated[0].kind}
            />
            <CandidateMarkLegend distanceGoalKm={distanceGoalKm} />
          </div>
        )}
        {/* 候補は1枚ずつのカードで横に並べ、幅に収まらない分は一覧の中だけを横へ送る。縦には動かないので、縦のなぞりは
            板・パネルのスクロールへ渡る（縦に動く所を1つにする）。 */}
        <ChoiceCards ref={listRef} aria-label={t("outcome.list")}>
          {entries.map(({ route, group, name }, index) => {
            // 組み合わせたルートは名前の前の印で示す（意味は指を置いたときの吹き出しと読み上げの名前に持つ）。
            const splicedMeaning = group === "spliced" ? t("outcome.group.spliced") : null;
            const selected = route.id === selectedRoute?.id;
            const marks = marksOf.get(route.id) ?? [];
            return (
              <Fragment key={route.id}>
                {index > 0 && group !== entries[index - 1].group && <ChoiceCardsDivider />}
                {/* 段の中の空白は見た目には出ず、読み上げの名前でだけ項目を区切る。 */}
                <ChoiceCard
                  ref={selected ? selectedCardRef : undefined}
                  selected={selected}
                  usage={tabUsage}
                  // 選び直し（まだ選んでいない先頭のカードも選ぶ）、選んでいたカードでも押したらそのルートの全体へ収める。
                  onClick={() => {
                    if (route.id !== selectedRouteId) results.selectRoute(route.id);
                    results.focusRoute();
                  }}
                  bandColor={penaltyColor(route)}
                  marks={marks.length > 0 && <CandidateMarks marks={marks} distanceGoalKm={distanceGoalKm} />}
                >
                  {/* 1段目の左に名前、右に所要時間、2段目に並べ方に合わせた値を置き、名前の右の空きを詰める。 */}
                  <span className="grid grid-cols-[auto_auto] items-baseline gap-x-1.5 whitespace-nowrap">
                    <span className="text-caption inline-flex items-center gap-1 font-normal">
                      {splicedMeaning && (
                        <span role="img" aria-label={splicedMeaning} title={splicedMeaning} className="inline-flex">
                          <RouteSpliceIcon />
                        </span>
                      )}
                      {name}
                    </span>{" "}
                    {/* 並べ替えるのは生成した候補だけなので、組み合わせたルートの値は強めない。 */}
                    <CandidateCardFigures route={route} sort={group === "generated" ? sort : "recommended"} />
                  </span>
                </ChoiceCard>
              </Fragment>
            );
          })}
        </ChoiceCards>
        <SheetOpenContent>
          <RouteOutcomeDetail results={results} profileLayers={profileLayers} lens={lens} mapTheme={mapTheme} />
        </SheetOpenContent>
      </div>
    </>
  );
}

/**
 * 選んだ候補の詳細: おすすめの理由・推定の注意・道のりのグラフ（既定で畳む）・元との違い（編集で作ったルート）。グラフは地図と連動する（なぞると地図に地点と
 * 区間を出し、地図で押した区間をグラフで選ぶ）。
 */
function RouteOutcomeDetail({
  results,
  profileLayers,
  lens,
  mapTheme,
}: Pick<RouteOutcomeProps, "results" | "profileLayers" | "lens" | "mapTheme">) {
  const costCatalog = useCostAxisCatalog();
  const tp = useTranslations("route.profile");
  // 標高グラフは既定で畳み、開いたら候補を選び直しても開いたままにする（候補ごとに組み直す中身の外に持つ）。
  const [profileOpen, setProfileOpen] = useState(false);
  const { routes, shownCandidate: selectedRoute, selectedEdit, selectedRouteSegment, nameOf } = results;
  if (!selectedRoute) return null;
  // 先頭を出している間（まだ選んでいない）は、先頭が生成した候補なので元との違いは無い。
  const origin = selectedEdit?.origin;
  // 道のりのグラフの横軸の右端は一番長い候補。候補どうしで同じ物差しにし、面積（負荷）を見比べられるようにする。
  // 長さは道のりのグラフが選んだルートを測るのと同じ区間の点ごとの道のりで取り、丸めた`distance_km`の差で一番長い候補に終わりの印を出さない。
  const longestKm = Math.max(0, ...routes.map((route) => routeStretches(route.segments).at(-1)?.endKm ?? 0));
  // 1回の生成の候補は全部が周回か全部が目的地までで、組み合わせたルートも元の形のまま終わる。
  const endRole = routes.some((route) => route.kind === "destination") ? "destination" : "origin";
  return (
    <div
      // 候補を選び直したら、中身を新しく組む（前の候補のグラフの状態を持ち越さない）。
      key={selectedRoute.id}
      className="flex flex-col gap-2"
    >
      <RecommendationReason route={selectedRoute} />
      <MissingTravelDataNotice share={selectedRoute.missing_travel_data_share} />
      <RideBandNote kms={selectedRoute.ride_band_km} />
      {/* 道のりのグラフ。区間を選んでいる間も残す（動かして地点を選ぶ操作の置き場のため）。 */}
      {selectedRoute.segments.length > 0 && (
        <Disclosure
          open={profileOpen}
          onOpenChange={setProfileOpen}
          headerClassName="flex items-center gap-2"
          triggerClassName="text-body group flex min-w-0 flex-1 items-center gap-2 font-bold"
          usage={tp("toggleUsage")}
          summary={
            <>
              <DisclosureChevron />
              {tp("chart")} {/* 畳んでいる間だけ、図の代わりに獲得標高を添える。 */}
              {!profileOpen && selectedRoute.elevation_gain_m !== null && (
                <span className="font-normal text-muted-strong tabular-nums">
                  {tp("ascent", { value: String(Math.round(selectedRoute.elevation_gain_m)) })}
                </span>
              )}
            </>
          }
          // 畳んでいても地図で選んだ区間へ寄せられるよう、開け閉めの行に置く。
          trailing={selectedRouteSegment !== null && <SectionOnMapButton onMap={results.segmentOnMap} />}
        >
          <RouteProfile
            segments={selectedRoute.segments}
            catalog={costCatalog}
            penalty={selectedRoute.penalty}
            elevationGainM={selectedRoute.elevation_gain_m}
            lens={lens}
            mapTheme={mapTheme}
            longest={{ km: longestKm, endRole }}
            waypointKms={selectedRoute.waypoint_distances_km}
            arrivalClock={routeClock(selectedRoute)}
            selected={selectedRouteSegment}
            onSelect={results.selectSegment}
            layers={profileLayers}
          />
        </Disclosure>
      )}
      {origin && (
        <EditDifference
          originName={nameOf(origin.id)}
          origin={origin}
          edited={selectedRoute}
          onShowOrigin={() => results.showRoute(origin.id)}
        />
      )}
    </div>
  );
}
