"use client";

import { useTranslations } from "next-intl";
import { Fragment, useLayoutEffect, useRef, type CSSProperties } from "react";

import { SHEET_FIT_END_ATTRIBUTE } from "@/components/BottomSheet/BottomSheet";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import { RouteSpliceIcon } from "@/components/ui/icons/icons";
import { BurdenIcon, FastestRouteIcon } from "@/components/ui/icons/lucideIcons";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/Tabs/Tabs";
import { textVariants } from "@/components/ui/Text/Text";
import { useCostAxisCatalog, type CostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { cn } from "@/lib/cn";
import { windPreviousRunNotice } from "@/lib/previousRun";
import { costLensPaint, LENS_QUANTITY_LABEL } from "@/lib/mapDisplay/costLensPaint";
import type { MapTheme } from "@/lib/mapTheme";
import { NO_DATA_LEGEND_BAND } from "@/lib/mapDisplay/mapColorLegend";
import { bandAt, valueBands } from "@/lib/mapDisplay/valueScale";
import { routeClock } from "@/lib/routeClock";
import { formatPenaltyMinutes } from "@/lib/routePenalty";
import RouteProfile from "@/features/route/RouteProfile/RouteProfile";
import type { ProfileLayerSelection } from "@/features/route/RouteProfile/useProfileLayers";
import { CandidateFiguresInfo, MissingTravelDataNotice } from "@/features/route/RouteOutcome/CandidateFigureNotes";
import RouteSplicePanel from "@/features/route/RouteSplicePanel/RouteSplicePanel";
import { formatDurationShort, MINUTE_UNIT } from "@/lib/duration";
import EditDifference from "@/features/route/EditDifference/EditDifference";
import WarningText from "@/features/route/WarningText/WarningText";
import { routeListEntries, type RouteListGroup } from "@/features/route/routeTabLabel";
import { CONDITIONS_DIRTY_TEXT, type useRouteGeneration } from "@/features/route/useRouteGeneration";
import type { RouteResults } from "@/features/route/useRouteResults";
import type { SpliceSessionView } from "@/features/route/useSpliceSession";
import type { RouteCandidate } from "@/types/route";

/** 名前の列で群を見分ける印（意味は辞書の`route.outcome.group`が、指を置いたときの吹き出しと読み上げの名前に持つ）。生成した候補は印を持たない。 */
const GROUP_MARKS = {
  fastest: FastestRouteIcon,
  spliced: RouteSpliceIcon,
} as const satisfies Partial<Record<RouteListGroup, typeof FastestRouteIcon>>;

const hasMark = (group: RouteListGroup): group is keyof typeof GROUP_MARKS => group in GROUP_MARKS;

/** カードの下の帯の色。候補を並べるのと同じ、ルート全体の1kmあたりの難所（曲がる所と、好む道・避ける道の増減を含む）を、総合のレンズの段で
 * 示す。値が無ければ値なしの色。 */
function penaltyColor(route: RouteCandidate, catalog: CostAxisCatalog, ground: MapTheme): string {
  if (catalog.lenses === null || route.penalty_seconds_per_km === null) return NO_DATA_LEGEND_BAND.color;
  return bandAt(valueBands(costLensPaint(catalog.lenses.totalLens, ground)), route.penalty_seconds_per_km).color;
}

type RouteGeneration = ReturnType<typeof useRouteGeneration>;

interface RouteOutcomeProps {
  results: RouteResults;
  /** 生成の進み方・条件のずれ。 */
  generation: Pick<RouteGeneration, "running" | "progressLabel" | "conditionsDirty" | "destinationCorrected">;
  splice: Pick<SpliceSessionView, "panel">;
  /** 道のりのグラフに重ねるレイヤの選択（走行中の図と共有する）。 */
  profileLayers: ProfileLayerSelection;
  /** 地図の地の明るさ。カードの帯を、地図のルートの線と同じ色の組で塗る。 */
  mapTheme: MapTheme;
}

/**
 * 「ルート結果」の中身（デスクトップの区分・モバイルのシートの両方）: 生成前・生成中の案内、候補の一覧（横に並ぶカード）と
 * 選んだ候補の中身・地図で押した区間の詳細、編集中は区間の乗り換えの編集面。候補1本への操作は見出しの行が持つ
 * （`features/route/RouteCandidateActions/RouteCandidateActions.tsx`）。
 */
export default function RouteOutcome({ results, generation, splice, profileLayers, mapTheme }: RouteOutcomeProps) {
  const t = useTranslations("route");
  const costCatalog = useCostAxisCatalog();
  const { routes, selectedRouteId, selectedRouteSegment, reusedRouteId } = results;
  // 選んだカードを一覧の見える範囲へ送る（地図や「元を見る」で選び直したとき・乗り換えで作った経路と同じ道だったので
  // 選んだとき）。送るのは一覧の横だけで、シートやパネルを縦に動かさない（下の中身を読んでいる最中に上へ飛ばない）。
  const listRef = useRef<HTMLDivElement>(null);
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
  }, [selectedRouteId, reusedRouteId]);

  // 作っている間の進み方。候補が無い間も、並んだ候補を作り直している間も、編集の間も出す（押した手応えを結果の側でも見せる）。
  const progress = generation.running && (
    <p className={cn(textVariants({ variant: "hint" }), "m-0")}>{generation.progressLabel}</p>
  );
  // 候補が無い間（生成前・生成中）の案内。候補0件の理由と失敗は、ここでなく窓で知らせる。
  if (routes.length === 0) {
    return (
      progress || (
        <p className={textVariants({ variant: "hint" })}>
          <GuideText text={t("outcome.empty")} />
        </p>
      )
    );
  }

  const entries = routeListEntries(results.generated, results.edits);
  const nameOf = (routeId: string) => entries.find((entry) => entry.route.id === routeId)?.name ?? "";
  // 編集中は同じ場所が編集面になる（「ルート編集」という別の置き場を持たない）。元は1本に固定で、相手を
  // 選び直しても変わらない。
  if (splice.panel) {
    const { sameRouteId, ...panel } = splice.panel;
    return (
      <>
        {progress}
        <RouteSplicePanel
          {...panel}
          catalog={costCatalog}
          sameRouteName={sameRouteId === null ? null : nameOf(sameRouteId)}
        />
      </>
    );
  }

  // 編集で作ったルートの中身に、元との違いを出す。
  function renderEditDifference(route: RouteCandidate) {
    const edit = results.edits.find((item) => item.route.id === route.id);
    const origin = edit && routes.find((candidate) => candidate.id === edit.originId);
    if (!edit || !origin) return null;
    return (
      <EditDifference
        originName={nameOf(origin.id)}
        origin={origin}
        edited={route}
        onShowOrigin={() => results.showRoute(origin.id)}
      />
    );
  }

  // 候補ごとのタブの1段で、タブの切り替えが候補の切り替えを兼ねる。中身は上から、候補の一覧（所要と難所はカードが出す）・
  // 推定の注意・道のりのグラフ・元との違いの順で、狭い高さでも候補の切り替えと所要・難所が先に見える。
  // 道のりのグラフの横軸の右端。候補どうしで同じ物差しにし、面積（負荷）を見比べられるようにする。
  const longestDistanceKm = Math.max(0, ...routes.map((route) => route.distance_km));
  const selectedValue = selectedRouteId ?? routes[0].id;
  const tabUsage = t("outcome.tabUsage", { marks: t("outcome.marks"), lens: LENS_QUANTITY_LABEL });
  const windNotice = windPreviousRunNotice(
    routes.find((route) => route.wind_previous_run_from !== null)?.wind_previous_run_from,
  );

  return (
    <>
      {progress}
      {generation.conditionsDirty && !generation.running && <WarningText>{CONDITIONS_DIRTY_TEXT}</WarningText>}
      {generation.destinationCorrected && <WarningText>{t("outcome.destinationCorrected")}</WarningText>}
      {windNotice !== null && <WarningText>{windNotice}</WarningText>}
      {reusedRouteId !== null && (
        <p className={cn(textVariants({ variant: "hint" }), "m-0")}>
          {t("outcome.reused", { name: nameOf(reusedRouteId) })}
        </p>
      )}
      <Tabs className="flex flex-col gap-2" value={selectedValue} onValueChange={results.selectRoute}>
        {/* 候補は1枚ずつのカードで横に並べ、幅に収まらない分は一覧の中だけを横へ送る。縦には動かないので、縦のなぞりは
            シート・パネルのスクロールへ渡る（縦に動く所を1つにする）。 */}
        <TabsList ref={listRef} variant="cards" aria-label={t("outcome.list")}>
          {/* カードの数字の見方の見本。カードの中に語を足すとカードが広がるので、並びの先頭に同じ高さで置き、枠を点線にして
              候補と見分ける。タブではないので押しても候補は選ばれない。印の意味は、カードの印の名前と(i)の説明が持つ。 */}
          <div
            role="group"
            aria-label={t("outcome.figuresSample")}
            className="flex min-w-[5.25rem] flex-none flex-col whitespace-nowrap justify-start gap-0.5 rounded-sm border border-dashed border-[var(--color-border)] px-1.5 pt-1 text-[length:var(--font-size-xs)] text-[var(--color-muted-strong)]"
          >
            <span className="flex items-center justify-between gap-1">
              <CandidateFiguresInfo />
              <span>{t("figures.distance")}</span>
            </span>
            <span className="flex items-center justify-between gap-1">
              <span>{t("figures.duration")}</span>
              <span className="inline-flex items-center gap-0.5">
                <BurdenIcon size={11} />
                {t("figures.burden")}
              </span>
            </span>
          </div>
          {entries.map(({ route, group, label }, index) => {
            const mark = hasMark(group) ? { Icon: GROUP_MARKS[group], meaning: t(`outcome.group.${group}`) } : null;
            return (
              <Fragment key={route.id}>
                {index > 0 && group !== entries[index - 1].group && (
                  <hr className="m-0 w-0 flex-none self-stretch border-0 border-l border-[var(--color-border)]" />
                )}
                {/* 段の中の空白は見た目には出ず、読み上げの名前でだけ項目を区切る。 */}
                <TabsTrigger
                  ref={route.id === selectedValue ? selectedCardRef : undefined}
                  value={route.id}
                  usage={tabUsage}
                  // 選びはタブが（変わったときだけ）知らせ、押したら選んでいたカードでも全体へ収める。
                  onClick={results.focusRoute}
                >
                  <span className="flex items-baseline justify-between gap-1">
                    <span className="inline-flex items-center gap-0.5">
                      {mark && (
                        <span role="img" aria-label={mark.meaning} title={mark.meaning} className="inline-flex">
                          <mark.Icon size={12} />
                        </span>
                      )}
                      {label}
                    </span>{" "}
                    <span>
                      {route.distance_km.toFixed(1)}
                      <span className="text-[length:var(--font-size-xs)] font-normal">km</span>
                    </span>
                  </span>{" "}
                  <span className="flex items-center justify-between gap-1 font-normal text-[var(--color-muted-strong)]">
                    <span>
                      {route.estimated_duration_seconds === null
                        ? "—"
                        : formatDurationShort(route.estimated_duration_seconds)}
                    </span>{" "}
                    <span className="inline-flex items-center gap-0.5">
                      <span
                        aria-hidden="true"
                        title={t("figures.burden")}
                        className="inline-flex text-[var(--color-muted)]"
                      >
                        <BurdenIcon size={11} />
                      </span>
                      <span className="sr-only">{t("figures.burden")}</span>
                      {formatPenaltyMinutes(route.penalty.total_seconds)}
                      <span className="sr-only">{MINUTE_UNIT}</span>
                    </span>
                  </span>
                  <span
                    aria-hidden
                    className="-mx-1.5 mt-1 h-[3px]"
                    style={{ backgroundColor: penaltyColor(route, costCatalog, mapTheme) }}
                  />
                </TabsTrigger>
              </Fragment>
            );
          })}
        </TabsList>
        {routes.map((route) => (
          <TabsContent
            key={route.id}
            // 結果の中の道のりのグラフ（図の名前の帯の下に描く高さ）は、シートを低く保つため走行中の地図の下の図より低くする。
            className="flex flex-col gap-2 data-[state=inactive]:hidden"
            style={{ "--profile-chart-height": "4.25rem" } as CSSProperties}
            value={route.id}
          >
            <MissingTravelDataNotice share={route.missing_travel_data_share} />
            {/* 道のりのグラフ。区間を選んでいる間も残す（動かして地点を選ぶ操作の置き場のため）。選んでいる間は、その地点の
                詳しくをグラフが自分の下に出す。シートは、高さを決めていなければ、開いたときにここの下端までの高さに合わせる。 */}
            {route.segments.length > 0 && (
              <div {...{ [SHEET_FIT_END_ATTRIBUTE]: "" }}>
                <RouteProfile
                  segments={route.segments}
                  catalog={costCatalog}
                  penalty={route.penalty}
                  facts={route.facts.axes}
                  scaleKm={longestDistanceKm}
                  waypointKms={route.waypoint_distances_km}
                  arrivalClock={routeClock(route)}
                  selected={selectedRouteSegment}
                  onSelect={results.selectSegment}
                  segmentOnMap={results.segmentOnMap}
                  layers={profileLayers}
                />
              </div>
            )}
            {renderEditDifference(route)}
          </TabsContent>
        ))}
      </Tabs>
    </>
  );
}
