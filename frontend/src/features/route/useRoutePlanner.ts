"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";

import {
  useRouteGeneration,
  type RouteGenerationInputs,
  type RouteOutcomeKind,
} from "@/features/route/useRouteGeneration";
import { useRouteResults, type RouteResultsEvents } from "@/features/route/useRouteResults";
import { useRouteEdit } from "@/features/route/useRouteEdit";
import { useRoadWaypoints } from "@/features/route/useRoadWaypoints";

/** 生成の入力のうち、ページから渡すもの（候補の有無と生成の結果の受け取り先は結果の側がつなぐ）。 */
interface RoutePlannerInputs extends Pick<
  RouteGenerationInputs,
  "conditions" | "origin" | "originLocated" | "departure" | "assumedSpeedKmh" | "onOriginMissing"
> {
  /** 生成の結果か、編集で作った経路が出た。押した操作1回に1度。 */
  onOutcome: (outcome: RouteOutcomeKind) => void;
  /** ルート編集を始めた。 */
  onEditStart: () => void;
  /** 結果の操作が知らせること（選んだ区間が替わった・地図に収める・見せる）。 */
  told: RouteResultsEvents;
  /** 走行中か（案内しているルートを、後から届いた結果で替えない）。 */
  riding: boolean;
}

/**
 * ルートを作る機能の入口: 結果（`useRouteResults`）・生成（`useRouteGeneration`）・ルート編集（`useRouteEdit`）・必ず通る道（`useRoadWaypoints`）を
 * つなぐ。生成と編集が作った候補を結果へ入れ、全消去は結果と生成の両方を消し、待っている生成・続きの検索・道をつなぐ要求をやめる
 * （編集は生成に結びつくので一緒に終わる）。
 */
export function useRoutePlanner({ onOutcome, onEditStart, told, riding, ...generationInputs }: RoutePlannerInputs) {
  const results = useRouteResults(told);
  const { replaceWithGenerated, clearNews, mergeMore, addEdit, showRoute, clear: clearResults } = results;
  // 走行中か編集中か。続きの検索の結果は待った後に届くので、届いたときの値を読む。
  const holding = useRef(false);

  const generation = useRouteGeneration({
    ...generationInputs,
    hasRoutes: results.hasRoutes,
    onGenerated: replaceWithGenerated,
    onMoreStart: clearNews,
    onMore: (found) => mergeMore(found, holding.current),
    onOutcome,
  });
  const { clear: clearGeneration, cancel: cancelGeneration } = generation;

  const edit = useRouteEdit({
    routes: results.routes,
    generatedInput: generation.generatedInput,
    onApplied: (route, origin) => {
      if (origin === null) showRoute(route, true);
      else addEdit(route, origin);
      onOutcome("fresh");
    },
    onShowPath: (path) => told.onShowRoute(path, false),
    // 編集を始めたら、作っている生成はやめる（届いた結果が、編集しているルートの元を替える）。
    onStart: () => {
      cancelGeneration();
      onEditStart();
    },
  });

  useEffect(() => {
    holding.current = riding || edit.editingRoute !== null;
  });
  // 走り出したら、作っている生成はやめる（届いた結果が、案内するルートを替える）。
  useEffect(() => {
    if (riding) cancelGeneration();
  }, [riding, cancelGeneration]);

  const roads = useRoadWaypoints({
    conditions: generationInputs.conditions,
    departure: generationInputs.departure,
    assumedSpeedKmh: generationInputs.assumedSpeedKmh,
    generatedInput: generation.generatedInput,
    selectedCandidate: results.selectedCandidate,
  });
  const { stop: stopRoad } = roads;

  /** 生成したルート（候補・選択・作った条件・案内）を消す。地点のピンは消さない。 */
  const clear = useCallback(() => {
    cancelGeneration();
    stopRoad();
    clearResults();
    clearGeneration();
  }, [cancelGeneration, stopRoad, clearResults, clearGeneration]);

  // 編集で作ったルートを選んでいる間、地図には元のルートだけを参考線として重ねる（ほかの候補まで並ぶと、変えた区間が
  // どれとの差か読めない）。編集している間は、編集中の1本だけにする。走行中は案内している1本だけにする（ほかの候補は走り出す前の
  // 出発地から作ったもので、線に指が触れると案内がそれへ替わる）。
  const { selectedEdit, selectedCandidate } = results;
  const mapRoutes = useMemo(
    () =>
      edit.editingRoute !== null && edit.shownRoute !== null
        ? [{ ...edit.shownRoute, id: edit.editingRoute.id }]
        : riding
          ? results.routes.filter((route) => route === selectedCandidate)
          : selectedEdit?.origin
            ? [selectedEdit.origin, selectedEdit.route]
            : results.routes,
    [edit.editingRoute, edit.shownRoute, riding, selectedCandidate, selectedEdit, results.routes],
  );

  // 選んでいる区間は、いま見せているルートのものだけを渡す（編集で道が替わったら、外れた道の区間を指したまま残さない）。
  const { selectedRouteSegment: picked, shownCandidate } = results;
  const visible = edit.shownRoute ?? shownCandidate;
  const selectedRouteSegment = picked !== null && visible?.segments.includes(picked.segment) === true ? picked : null;

  return {
    results: { ...results, selectedRouteSegment },
    generation,
    edit,
    /** 経由地の必ず通る道を引く操作。 */
    roads,
    clear,
    /** 地図に描くルート。 */
    mapRoutes,
  };
}
