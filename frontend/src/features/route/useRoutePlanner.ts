"use client";

import { useCallback, useMemo } from "react";

import {
  useRouteGeneration,
  type RouteGenerationInputs,
  type RouteOutcomeKind,
} from "@/features/route/useRouteGeneration";
import { useRouteResults, type RouteResultsEvents } from "@/features/route/useRouteResults";
import { useSpliceSession } from "@/features/route/useSpliceSession";

/** 生成の入力のうち、ページから渡すもの（候補の有無と生成の結果の受け取り先は結果の側がつなぐ）。 */
interface RoutePlannerInputs extends Pick<
  RouteGenerationInputs,
  "conditions" | "origin" | "originLocated" | "departure" | "assumedSpeedKmh" | "onOriginMissing"
> {
  /** 生成の結果か、乗り換えで作った経路が出た。押した操作1回に1度。 */
  onOutcome: (outcome: RouteOutcomeKind) => void;
  /** 結果の操作が知らせること（選んだ区間が替わった・地図に収める・見せる）。 */
  told?: RouteResultsEvents;
  /** 乗り換え先の帯を始めた・選んだ・入れ替えた・戻したときに、描いた帯へ地図を寄せる。 */
  onShowStretches?: () => void;
}

/**
 * ルートを作る機能の入口: 結果（`useRouteResults`）・生成（`useRouteGeneration`）・区間の乗り換え（`useSpliceSession`）を
 * つなぐ。生成と乗り換えが作った候補を結果へ入れ、全消去は結果と生成の両方を消す（乗り換えの編集は生成に結びつくので
 * 一緒に終わる）。乗り換えで作り始めると、直前の生成の失敗の文言を残さない。
 */
export function useRoutePlanner({ onOutcome, told, onShowStretches, ...generationInputs }: RoutePlannerInputs) {
  const results = useRouteResults(told);
  const { replaceWithGenerated, addEdit, selectReused, clear: clearResults } = results;

  const generation = useRouteGeneration({
    ...generationInputs,
    hasRoutes: results.hasRoutes,
    onGenerated: replaceWithGenerated,
    onOutcome,
  });
  const { clear: clearGeneration } = generation;

  const splice = useSpliceSession({
    routes: results.routes,
    generatedInput: generation.generatedInput,
    hasSelectedRoute: results.selectedCandidate !== null,
    onApplied: (applied) => {
      if ("created" in applied) addEdit(applied.created, applied.originId);
      else selectReused(applied.existingRoute);
      onOutcome("fresh");
    },
    onShowStretches,
  });

  /** 生成したルート（候補・選択・作った条件・案内）を消す。地点のピンは消さない。 */
  const clear = useCallback(() => {
    clearResults();
    clearGeneration();
  }, [clearResults, clearGeneration]);

  // 編集で作ったルートを選んでいる間、地図には元のルートだけを参考線として重ねる（ほかの候補まで並ぶと、変えた区間が
  // どれとの差か読めない）。編集している間は乗り換え先を探すので全部を出す。
  const { selectedEdit } = results;
  const mapRoutes = useMemo(
    () =>
      splice.editingRoute === null && selectedEdit?.origin ? [selectedEdit.origin, selectedEdit.route] : results.routes,
    [splice.editingRoute, selectedEdit, results.routes],
  );

  return {
    results,
    generation,
    splice,
    clear,
    /** 地図に描くルート。 */
    mapRoutes,
  };
}
