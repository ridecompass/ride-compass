"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  useRouteGeneration,
  type GeneratedConditions,
  type RouteGenerationInputs,
  type RouteOutcomeKind,
} from "@/features/route/useRouteGeneration";
import { useRouteResults, type SavedRouteResults } from "@/features/route/useRouteResults";
import type { Coordinates } from "@/types/route";
import { useSpliceSession } from "@/features/route/useSpliceSession";

/** 生成の入力のうち、ページから渡すもの（候補の有無と生成の結果の受け取り先は結果の側がつなぐ）。 */
interface RoutePlannerInputs extends Pick<
  RouteGenerationInputs,
  "conditions" | "origin" | "originLocated" | "departure" | "assumedSpeedKmh" | "onOriginMissing"
> {
  /** 「ルートの候補」でしか中身が見えない結果が出た（生成の結果・入力の誤り・乗り換えで作った経路）。押した操作1回に1度。 */
  onOutcome: (outcome: RouteOutcomeKind) => void;
  /** 前の候補へ戻すとき、出発地が今と違えばその地点を置き直す。 */
  onOriginRestore: (origin: Coordinates) => void;
}

/** 作り直す前に出していた候補と、それを作った条件。 */
interface PreviousCandidates {
  results: SavedRouteResults;
  generated: GeneratedConditions;
}

/**
 * ルートを作る機能の入口: 結果（`useRouteResults`）・生成（`useRouteGeneration`）・区間の乗り換え（`useSpliceSession`）を
 * つなぐ。生成と乗り換えが作った候補を結果へ入れ、全消去は結果と生成の両方を消す（乗り換えの編集は生成に結びつくので
 * 一緒に終わる）。乗り換えで作り始めると、直前の生成の失敗の文言を残さない。
 * 作り直すと、それまで出していた候補を1つ前の分だけ取っておき、候補と条件の入力を一緒に戻せる。
 */
export function useRoutePlanner({ conditions, onOutcome, onOriginRestore, ...generationInputs }: RoutePlannerInputs) {
  const results = useRouteResults();
  const { replaceWithGenerated, addEdit, selectReused, clear: clearResults } = results;
  const [previous, setPrevious] = useState<PreviousCandidates | null>(null);
  // 作り直しの結果が届いたときに取っておく、そのとき出している候補（生成の結果は描画の外で届くので、描画ごとに写しておく）。
  const shown = useRef<PreviousCandidates | null>(null);

  const generation = useRouteGeneration({
    conditions,
    ...generationInputs,
    hasRoutes: results.routes.length > 0,
    onGenerated: (routes) => {
      // 出していた候補が無い（0件だった）ときは、その前に取っておいた分を持ち続ける。
      if (shown.current !== null) setPrevious(shown.current);
      replaceWithGenerated(routes);
    },
    onOutcome,
  });
  const { clear: clearGeneration } = generation;

  useEffect(() => {
    shown.current =
      generation.generated !== null && results.routes.length > 0
        ? { results: results.saved, generated: generation.generated }
        : null;
  });

  /** 取っておいた前の候補へ、候補と条件の入力を一緒に戻す（戻したら取っておいた分は無くなる）。 */
  const restorePrevious = () => {
    if (previous === null) return;
    const { origin } = previous.generated.input;
    results.restore(previous.results);
    generation.restore(previous.generated);
    conditions.restore(previous.generated.snapshot);
    if (
      origin.latitude !== generationInputs.origin.latitude ||
      origin.longitude !== generationInputs.origin.longitude
    ) {
      onOriginRestore(origin);
    }
    setPrevious(null);
    onOutcome("fresh");
  };

  const splice = useSpliceSession({
    routes: results.routes,
    generatedInput: generation.generatedInput,
    hasSelectedRoute: results.selectedCandidate !== null,
    onApplied: (applied) => {
      if ("created" in applied) addEdit(applied.created, applied.originId);
      else selectReused(applied.existingRouteId);
      onOutcome("fresh");
    },
  });

  /** 生成したルート（候補・選択・作った条件・案内）を消す。地点のピンは消さない。 */
  const clear = useCallback(() => {
    clearResults();
    clearGeneration();
    setPrevious(null);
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
    /** 作り直す前の候補へ戻せるとき、戻す口と、いま出している候補の件数・作った条件（戻せなければnull）。 */
    previous:
      previous !== null && generation.generated !== null && !generation.running
        ? { restore: restorePrevious, count: results.generated.length, generated: generation.generated }
        : null,
    /** 地図に描くルート。 */
    mapRoutes,
  };
}
