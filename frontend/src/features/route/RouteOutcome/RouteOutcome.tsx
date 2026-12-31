"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { SheetOpenContent, useSheet } from "@/components/BottomSheet/BottomSheet";
import Disclosure, { DisclosureChevron } from "@/components/Disclosure/Disclosure";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import { textVariants } from "@/components/ui/Text/Text";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { cn } from "@/lib/cn";
import { routeClock } from "@/lib/routeClock";
import { routeStretches } from "@/lib/routeDistance";
import { windPreviousRunNotice } from "@/lib/previousRun";
import { LENS_QUANTITY_LABEL } from "@/lib/mapDisplay/costLensPaint";
import { formatPenalty } from "@/lib/routePenalty";
import { SectionOnMapButton } from "@/features/route/SectionOnMapButton/SectionOnMapButton";
import { CandidateCards } from "@/features/route/RouteOutcome/CandidateCards";
import { MoreRoutesButton } from "@/features/route/RouteOutcome/MoreRoutesButton";
import { MissingTravelDataNotice, RideBandNote } from "@/features/route/RouteOutcome/CandidateFigureNotes";
import RouteEditPanel from "@/features/route/RouteEditPanel/RouteEditPanel";
import EditDifference from "@/features/route/EditDifference/EditDifference";
import RouteProfile from "@/features/route/RouteProfile/RouteProfile";
import WarningText from "@/features/route/WarningText/WarningText";
import type { useRouteGeneration } from "@/features/route/useRouteGeneration";
import type { RouteResults } from "@/features/route/useRouteResults";
import type { RouteEditView } from "@/features/route/useRouteEdit";

type RouteGeneration = ReturnType<typeof useRouteGeneration>;

interface RouteOutcomeProps {
  results: RouteResults;
  /** 生成の進み方・目的地の補正・候補に添える知らせ。 */
  generation: Pick<RouteGeneration, "destinationCorrected" | "notices" | "running" | "progressLabel" | "more">;
  edit: Pick<RouteEditView, "panel" | "refusal">;
}

/**
 * 「ルートの候補」の中身（デスクトップの区分・モバイルの板の両方）: 生成前・生成中の案内、候補の一覧（横に並ぶカード）と
 * 選んだ候補の中身・地図で押した区間の詳細、デスクトップの編集中はルート編集の面（モバイルは専用の画面を出し、ここを通らない）。候補1本への操作は見出しの行が持つ
 * （`features/route/RouteCandidateActions/RouteCandidateActions.tsx`）。
 */
export default function RouteOutcome({ results, generation, edit }: RouteOutcomeProps) {
  const t = useTranslations("route");
  const { routes, selectedRouteId, reusedRouteId, sort } = results;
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
  const origins = new Map(results.edits.map(({ route, origin }) => [route.id, origin]));
  const selectedRoute = results.shownCandidate;
  // 編集中は同じ場所が編集面になる（「ルート編集」という別の置き場を持たない）。元は1本に固定で、相手を
  // 選び直しても変わらない。
  if (edit.panel) {
    return (
      <>
        {progress}
        <RouteEditPanel {...edit.panel} segment={results} />
      </>
    );
  }

  // 候補のカードの1段で、カードを押すと候補を選ぶ。カードの下に選んだ候補の詳細を置く。「走行開始」は見出しの行が持つ。
  const tabUsage = t("outcome.tabUsage", { quantity: LENS_QUANTITY_LABEL, marks: t("outcome.marks") });
  const windNotice = windPreviousRunNotice(
    routes.find((route) => route.wind_previous_run_from !== null)?.wind_previous_run_from,
  );

  return (
    <>
      {progress}
      {generation.destinationCorrected && <WarningText>{t("outcome.destinationCorrected")}</WarningText>}
      {generation.notices.map((notice) => (
        <WarningText key={notice}>{notice}</WarningText>
      ))}
      {windNotice !== null && <WarningText>{windNotice}</WarningText>}
      {edit.refusal !== null && <p className={cn(textVariants({ variant: "hint" }), "m-0")}>{edit.refusal}</p>}
      {reusedRouteId !== null && (
        <p className={cn(textVariants({ variant: "hint" }), "m-0")}>
          {t("outcome.reused", { name: nameOf(reusedRouteId) })}
        </p>
      )}
      <div className="flex flex-col gap-2">
        <CandidateCards
          label={t("outcome.list")}
          usage={tabUsage}
          entries={entries.map((entry) => ({ ...entry, origin: origins.get(entry.route.id) }))}
          compared={results.generated}
          news={results.news}
          selectedId={selectedRoute?.id ?? null}
          // 選び直し（まだ選んでいない先頭のカードも選ぶ）、選んでいたカードでも押したらそのルートの全体へ収める。
          onPress={(route) => {
            if (route.id !== selectedRouteId) results.selectRoute(route.id);
            results.focusRoute(route);
          }}
          sort={sort}
          onSort={results.setSort}
          distanceGoalKm={results.distanceGoalKm}
          trailing={generation.more && <MoreRoutesButton more={generation.more} generating={generation.running} />}
        />
        <RouteOutcomeDetail results={results} />
      </div>
    </>
  );
}

/**
 * 選んだ候補の詳細: 推定の注意・道のりのグラフ（既定で畳む）・元との違い（編集で作ったルート）。グラフは地図と連動する（なぞると地図に地点と
 * 区間を出し、地図で押した区間をグラフで選ぶ）。スマホの板では、グラフの開け閉めを板の段と1つにし、元との違いも開いた段で出す。
 */
function RouteOutcomeDetail({ results }: Pick<RouteOutcomeProps, "results">) {
  const tp = useTranslations("route.profile");
  const costCatalog = useCostAxisCatalog();
  // 標高グラフは既定で畳み、開いたら候補を選び直しても開いたままにする（候補ごとに組み直す中身の外に持つ）。
  const [panelProfileOpen, setPanelProfileOpen] = useState(false);
  const sheet = useSheet();
  const profileOpen = sheet === null ? panelProfileOpen : sheet.level === "open";
  const setProfileOpen = (open: boolean) =>
    sheet === null ? setPanelProfileOpen(open) : sheet.onLevelChange(open ? "open" : "closed");
  const { routes, shownCandidate: selectedRoute, selectedEdit, selectedRouteSegment, nameOf } = results;
  if (!selectedRoute) return null;
  // 先頭を出している間（まだ選んでいない）は、先頭が生成した候補なので元との違いは無い。
  const origin = selectedEdit?.origin;
  // 道のりのグラフの横軸の右端は一番長い候補。候補どうしで同じ物差しにし、面積（負荷）を見比べられるようにする。
  // 長さは道のりのグラフが選んだルートを測るのと同じ区間の点ごとの道のりで取り、丸めた`distance_km`の差で一番長い候補に終わりの印を出さない。
  const longestKm = Math.max(0, ...routes.map((route) => routeStretches(route.segments).at(-1)?.endKm ?? 0));
  return (
    <div
      // 候補を選び直したら、中身を新しく組む（前の候補のグラフの状態を持ち越さない）。
      key={selectedRoute.id}
      className="flex flex-col gap-2"
    >
      <MissingTravelDataNotice share={selectedRoute.missing_travel_data_share} />
      <RideBandNote kms={selectedRoute.ride_band_km} />
      {/* 道のりのグラフ。区間を選んでいる間も残す（動かして地点を選ぶ操作の置き場のため）。 */}
      {selectedRoute.segments.length > 0 && (
        <Disclosure
          open={profileOpen}
          onOpenChange={setProfileOpen}
          keepBody
          headerClassName="flex items-center gap-2"
          triggerClassName="text-body group flex min-w-0 flex-1 items-center gap-2 font-bold"
          usage={tp("toggleUsage")}
          heading={3}
          summary={
            <>
              <DisclosureChevron />
              {/* 「区間へ移動」が並んで幅が足りない間は、値を題の下の行へ折り返す。 */}
              <span className="flex min-w-0 flex-wrap gap-x-2 whitespace-nowrap">
                {tp("chart")}
                {selectedRoute.elevation_gain_m !== null && (
                  <span className="font-normal text-muted-strong tabular-nums">
                    {tp("ascent", { value: String(Math.round(selectedRoute.elevation_gain_m)) })}
                  </span>
                )}
                <span className="font-normal text-muted-strong tabular-nums">
                  {tp("burdenTotal", { value: formatPenalty(selectedRoute.penalty.burden_seconds) })}
                </span>
              </span>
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
            longest={{
              km: longestKm,
              // 1回の生成の候補は全部が周回か全部が目的地までで、編集したルートも元の形のまま終わる。
              endRole: routes.some((route) => route.kind === "destination") ? "destination" : "origin",
            }}
            waypointKms={selectedRoute.waypoint_distances_km}
            arrivalClock={routeClock(selectedRoute)}
            selected={selectedRouteSegment}
            onSelect={results.selectSegment}
            heading={false}
            spots={{ spots: selectedRoute.hard_spots, focus: results.focusedSpots, onFocus: results.focusSpot }}
          />
        </Disclosure>
      )}
      {origin && (
        <SheetOpenContent>
          <EditDifference
            originName={nameOf(origin.id)}
            origin={origin}
            edited={selectedRoute}
            onShowOrigin={() => results.showRoute(origin)}
          />
        </SheetOpenContent>
      )}
    </div>
  );
}
