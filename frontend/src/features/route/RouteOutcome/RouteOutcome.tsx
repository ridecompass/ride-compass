"use client";

import { useTranslations } from "next-intl";
import { Fragment, useLayoutEffect, useRef, type CSSProperties } from "react";

import { SHEET_CLOSED_HIDDEN, SHEET_CLOSED_ONLY } from "@/components/BottomSheet/BottomSheet";
import { Button, EDGE_START } from "@/components/ui/Button/Button";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import { RouteSpliceIcon } from "@/components/ui/icons/icons";
import { FastestRouteIcon } from "@/components/ui/icons/lucideIcons";
import { ChoiceCard, ChoiceCards, ChoiceCardsDivider } from "@/components/ui/ChoiceCards/ChoiceCards";
import { SplitRow } from "@/components/ui/SplitRow/SplitRow";
import { textVariants } from "@/components/ui/Text/Text";
import { useCostAxisCatalog, type CostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { cn } from "@/lib/cn";
import { windPreviousRunNotice } from "@/lib/previousRun";
import { costLensPaint } from "@/lib/mapDisplay/costLensPaint";
import { NO_DATA_LEGEND_BAND } from "@/lib/mapDisplay/mapColorLegend";
import { bandAt, valueBands } from "@/lib/mapDisplay/valueScale";
import type { MapTheme } from "@/lib/mapTheme";
import { routeClock } from "@/lib/routeClock";
import { formatPenalty } from "@/lib/routePenalty";
import RouteProfile from "@/features/route/RouteProfile/RouteProfile";
import type { ProfileLayerSelection } from "@/features/route/RouteProfile/useProfileLayers";
import { MissingTravelDataNotice } from "@/features/route/RouteOutcome/CandidateFigureNotes";
import { RideRouteButton } from "@/features/route/RouteCandidateActions/RouteCandidateActions";
import type { RouteListGroup } from "@/features/route/routeTabLabel";
import RouteSplicePanel from "@/features/route/RouteSplicePanel/RouteSplicePanel";
import { formatDurationShort } from "@/lib/duration";
import EditDifference from "@/features/route/EditDifference/EditDifference";
import WarningText from "@/features/route/WarningText/WarningText";
import { CONDITIONS_DIRTY_TEXT, type useRouteGeneration } from "@/features/route/useRouteGeneration";
import type { RouteResults } from "@/features/route/useRouteResults";
import type { SpliceSessionView } from "@/features/route/useSpliceSession";
import type { RouteCandidate } from "@/types/route";
import { ForwardMark } from "@/components/ui/icons/marks";

/** 名前の列で群を見分ける印（意味は辞書の`route.outcome.group`が、指を置いたときの吹き出しと読み上げの名前に持つ）。生成した候補は印を持たない。 */
const GROUP_MARKS = {
  fastest: FastestRouteIcon,
  spliced: RouteSpliceIcon,
} as const satisfies Partial<Record<RouteListGroup, typeof FastestRouteIcon>>;

const hasMark = (group: RouteListGroup): group is keyof typeof GROUP_MARKS => group in GROUP_MARKS;

type RouteGeneration = ReturnType<typeof useRouteGeneration>;

interface RouteOutcomeProps {
  results: RouteResults;
  /** 生成の進み方・条件のずれ。 */
  generation: Pick<RouteGeneration, "running" | "progressLabel" | "conditionsDirty" | "destinationCorrected">;
  splice: Pick<SpliceSessionView, "panel">;
  /** 道のりのグラフに重ねるレイヤの選択（走行中の図と共有する）。 */
  profileLayers: ProfileLayerSelection;
  /** 「走行開始」を押した。無ければボタンを出さない（もう走っている間）。 */
  onRide?: (routeId: string) => void;
  /** 地図の地の明るさ。カードの帯を、地図のルートの線と同じ色の組で塗る。 */
  mapTheme: MapTheme;
  /** 選んだ候補の詳細（道のりのグラフ・注意・元との違い）を開く（スマホ）。あれば詳細をここに出さず入口（「区間ごとの負荷」）を置き、
   * 無ければ（PC）詳細をカードの下に続けて出す。 */
  onOpenDetail?: () => void;
}

interface CardFigure {
  value: number;
  text: string;
}

/** カードで見比べる列ごとの値と、その出し方（所要時間の無い候補は値を持たない）。どの列もいちばん小さい値が良い。 */
const cardValue = {
  duration: (route: RouteCandidate): CardFigure | null =>
    route.estimated_duration_seconds === null
      ? null
      : { value: route.estimated_duration_seconds, text: formatDurationShort(route.estimated_duration_seconds) },
  distance: (route: RouteCandidate): CardFigure => ({
    value: route.distance_km,
    text: `${route.distance_km.toFixed(1)}km`,
  }),
  burden: (route: RouteCandidate): CardFigure => ({
    value: route.penalty.total_seconds,
    text: formatPenalty(route.penalty.total_seconds),
  }),
};
type CardColumn = keyof typeof cardValue;

/** 列ごとに、いちばん良い値を出す候補。比べるのは出した文字で、丸めて同じに見える値は全部を良いとする（片方だけ強めると、
 * 同じ数字の強さが違って見える）。候補が1件なら比べる相手が無いので、どれも強めない。 */
function bestCardValues(routes: readonly RouteCandidate[]): Record<CardColumn, ReadonlySet<string>> {
  const best = (column: CardColumn): ReadonlySet<string> => {
    const shown = routes.flatMap((route) => {
      const figure = cardValue[column](route);
      return figure === null ? [] : [{ id: route.id, ...figure }];
    });
    if (routes.length < 2 || shown.length === 0) return new Set();
    const least = shown.reduce((a, b) => (b.value < a.value ? b : a));
    return new Set(shown.filter((entry) => entry.text === least.text).map((entry) => entry.id));
  };
  return { duration: best("duration"), distance: best("distance"), burden: best("burden") };
}

/** カードの1つの値。その列でいちばん良い値は、薄い緑の下地と太字で強め（`data-state="best"`）、読み上げにも添える（色だけで伝えない）。 */
function CardValue({ text, best }: { text: string; best: boolean }) {
  const t = useTranslations("route.outcome");
  return (
    <span
      data-state={best ? "best" : undefined}
      className={cn(best && "-ml-1 rounded-xs bg-best-soft px-1 font-bold text-foreground")}
    >
      {text}
      {best && <span className="sr-only">{t("best")}</span>}
    </span>
  );
}

/** カードの下の帯の色。候補を並べるのと同じ、ルート全体の1kmあたりの負荷（曲がる所と、好む道・避ける道の増減を含む）を、総合のレンズの段で
 * 示す。値が無ければ値なしの色。段の表は候補ごとに作り直さず、1度作って候補ごとに引く。 */
function penaltyColorOf(catalog: CostAxisCatalog, ground: MapTheme): (route: RouteCandidate) => string {
  const bands = catalog.lenses === null ? null : valueBands(costLensPaint(catalog.lenses.totalLens, ground));
  return (route) =>
    bands === null || route.penalty_seconds_per_km === null
      ? NO_DATA_LEGEND_BAND.color
      : bandAt(bands, route.penalty_seconds_per_km).color;
}

/**
 * 「ルートの候補」の中身（デスクトップの区分・モバイルの板の両方）: 生成前・生成中の案内、候補の一覧（横に並ぶカード）と
 * 選んだ候補の中身・地図で押した区間の詳細、編集中は区間の乗り換えの編集面。候補1本への操作は見出しの行が持つ
 * （`features/route/RouteCandidateActions/RouteCandidateActions.tsx`）。
 */
export default function RouteOutcome({
  results,
  generation,
  splice,
  profileLayers,
  onRide,
  mapTheme,
  onOpenDetail,
}: RouteOutcomeProps) {
  const t = useTranslations("route");
  const tCommon = useTranslations("common");
  const costCatalog = useCostAxisCatalog();
  const { routes, selectedRouteId, reusedRouteId } = results;
  // 選んだカードを一覧の見える範囲へ送る（地図や「元のルートを表示」で選び直したとき・乗り換えで作った経路と同じ道だったので
  // 選んだとき）。送るのは一覧の横だけで、板やパネルを縦に動かさない（下の中身を読んでいる最中に上へ飛ばない）。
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
          <GuideText text={t("outcome.empty", { settings: t("settingsTabs.label"), generate: t("generate.name") })} />
        </p>
      )
    );
  }

  const { entries, nameOf } = results;
  const selectedRoute = results.shownCandidate;
  // 閉じた板は、作っている間の進み方と、選んだ候補の「走行開始」だけを見せる（編集中も編集面を隠す）。
  const ride = selectedRoute && onRide && <RideRouteButton route={selectedRoute} onRide={onRide} />;
  // 編集中は同じ場所が編集面になる（「ルート編集」という別の置き場を持たない）。元は1本に固定で、相手を
  // 選び直しても変わらない。
  if (splice.panel) {
    const { sameRouteId, ...panel } = splice.panel;
    return (
      <>
        {progress}
        <div className={cn("contents", SHEET_CLOSED_HIDDEN)}>
          <RouteSplicePanel
            {...panel}
            catalog={costCatalog}
            sameRouteName={sameRouteId === null ? null : nameOf(sameRouteId)}
          />
        </div>
        {ride && <div className={cn(SHEET_CLOSED_ONLY, "justify-end")}>{ride}</div>}
      </>
    );
  }

  // 候補のカードの1段で、カードを押すと候補を選ぶ。カードは所要時間・距離・負荷を持ち、開かずに見比べられる。カードの下に
  // 詳細の入口（スマホ）と「走行開始」を置き、PC は詳細を続けて出す。
  const best = bestCardValues(routes);
  const penaltyColor = penaltyColorOf(costCatalog, mapTheme);
  const tabUsage = t("outcome.tabUsage", { marks: t("outcome.marks") });
  const windNotice = windPreviousRunNotice(
    routes.find((route) => route.wind_previous_run_from !== null)?.wind_previous_run_from,
  );

  return (
    <>
      {progress}
      <div className={cn("contents", SHEET_CLOSED_HIDDEN)}>
        {generation.conditionsDirty && !generation.running && <WarningText>{CONDITIONS_DIRTY_TEXT}</WarningText>}
        {generation.destinationCorrected && <WarningText>{t("outcome.destinationCorrected")}</WarningText>}
        {windNotice !== null && <WarningText>{windNotice}</WarningText>}
        {reusedRouteId !== null && (
          <p className={cn(textVariants({ variant: "hint" }), "m-0")}>
            {t("outcome.reused", { name: nameOf(reusedRouteId) })}
          </p>
        )}
      </div>
      <div className="flex flex-col gap-2">
        <div className={cn("contents", SHEET_CLOSED_HIDDEN)}>
          {/* 候補は1枚ずつのカードで横に並べ、幅に収まらない分は一覧の中だけを横へ送る。縦には動かないので、縦のなぞりは
              板・パネルのスクロールへ渡る（縦に動く所を1つにする）。 */}
          <ChoiceCards ref={listRef} aria-label={t("outcome.list")}>
            {entries.map(({ route, group, name }, index) => {
              const mark = hasMark(group) ? { Icon: GROUP_MARKS[group], meaning: t(`outcome.group.${group}`) } : null;
              const selected = route.id === selectedRoute?.id;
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
                  >
                    <span className="flex flex-col items-start whitespace-nowrap">
                      <span className="text-caption inline-flex items-center gap-1 font-normal">
                        {mark && (
                          <span role="img" aria-label={mark.meaning} title={mark.meaning} className="inline-flex">
                            <mark.Icon />
                          </span>
                        )}
                        {name}
                      </span>{" "}
                      <CardValue text={cardValue.duration(route)?.text ?? "—"} best={best.duration.has(route.id)} />{" "}
                      <span className="text-caption font-normal text-muted">
                        <CardValue text={cardValue.distance(route).text} best={best.distance.has(route.id)} />
                        {tCommon("listSeparator")}
                        {t.rich("outcome.burden", {
                          amount: () => (
                            <CardValue text={cardValue.burden(route).text} best={best.burden.has(route.id)} />
                          ),
                        })}
                      </span>
                    </span>
                  </ChoiceCard>
                </Fragment>
              );
            })}
          </ChoiceCards>
        </div>
        {selectedRoute && (onOpenDetail || onRide) && (
          // 走るのは選んだ候補だけ（どれで走るかを選んでから押す）。
          <SplitRow
            className="min-h-11"
            start={
              onOpenDetail && (
                <Button
                  variant="text"
                  size="sm"
                  className={cn(EDGE_START, SHEET_CLOSED_HIDDEN)}
                  onClick={onOpenDetail}
                  usage={t("outcome.detailUsage")}
                >
                  {t("difficulty.chart")}
                  <ForwardMark />
                </Button>
              )
            }
            end={ride}
          />
        )}
        {!onOpenDetail && <RouteOutcomeDetail results={results} profileLayers={profileLayers} />}
      </div>
    </>
  );
}

/**
 * 選んだ候補の詳細: 推定の注意・道のりのグラフ・元との違い（編集で作ったルート）。グラフは地図と連動する（なぞると地図に地点と
 * 区間を出し、地図で押した区間をグラフで選ぶ）。
 */
export function RouteOutcomeDetail({ results, profileLayers }: Pick<RouteOutcomeProps, "results" | "profileLayers">) {
  const costCatalog = useCostAxisCatalog();
  const { routes, shownCandidate: selectedRoute, selectedEdit, selectedRouteSegment, nameOf } = results;
  if (!selectedRoute) return null;
  // 先頭を出している間（まだ選んでいない）は、先頭が生成した候補なので元との違いは無い。
  const origin = selectedEdit?.origin;
  // 道のりのグラフの横軸の右端。候補どうしで同じ物差しにし、面積（負荷）を見比べられるようにする。
  const longestDistanceKm = Math.max(0, ...routes.map((route) => route.distance_km));
  return (
    <div
      // 候補を選び直したら、中身を新しく組む（前の候補のグラフの状態を持ち越さない）。
      key={selectedRoute.id}
      // 結果の中の道のりのグラフ（図の名前の帯の下に描く高さ）は、板を低く保つため走行中の地図の下の図より低くする。
      className="flex flex-col gap-2"
      style={{ "--profile-chart-height": "6rem" } as CSSProperties}
    >
      <MissingTravelDataNotice share={selectedRoute.missing_travel_data_share} />
      {/* 道のりのグラフ。区間を選んでいる間も残す（動かして地点を選ぶ操作の置き場のため）。選んでいる間は、その地点の
          詳しくをグラフが自分の下に出す。 */}
      {selectedRoute.segments.length > 0 && (
        <RouteProfile
          segments={selectedRoute.segments}
          catalog={costCatalog}
          penalty={selectedRoute.penalty}
          facts={selectedRoute.facts.axes}
          scaleKm={longestDistanceKm}
          waypointKms={selectedRoute.waypoint_distances_km}
          arrivalClock={routeClock(selectedRoute)}
          selected={selectedRouteSegment}
          onSelect={results.selectSegment}
          segmentOnMap={results.segmentOnMap}
          layers={profileLayers}
        />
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
