"use client";

import { useCallback, useMemo } from "react";

import { targetsDistance, type GenerationConditionsSnapshot } from "@/features/route/generationConditions";
import { usePointPlacement } from "@/features/route/usePointPlacement";
import { useStoredConditions } from "@/features/route/useStoredConditions";
import type { Coordinates } from "@/types/route";

interface GenerationConditionsInputs {
  /** 地図で出発地を置いたとき（出発地は位置の取得と同じ持ち主が持つ）。 */
  onOriginPlace: (point: Coordinates) => void;
  /** 出発地が分かっているか（取れたか、手で置いたか）。 */
  originLocated: boolean;
}

/**
 * 生成の条件（「ルート設定」の入力）: 端末に保存する条件と地点（出発地以外）を合わせ、いまの条件を1つの形で返し、
 * 形の切り替えを持つ。
 */
export function useGenerationConditions({ onOriginPlace, originLocated }: GenerationConditionsInputs) {
  const stored = useStoredConditions();
  const { loop, setLoop } = stored;
  const { clearChosenPoint, ...points } = usePointPlacement({
    loop,
    onOriginPlace,
    originLocated,
  });

  // 形を切り替えると、選んでいる地点を既定へ戻す。
  const switchShape = useCallback(
    (nextLoop: boolean) => {
      setLoop(nextLoop);
      clearChosenPoint();
    },
    [setLoop, clearChosenPoint],
  );

  // いまの条件を1つの形で返す（生成の入力はこれを読む）。
  const snapshot: GenerationConditionsSnapshot = useMemo(
    () => ({
      loop,
      distanceTargeted: stored.distanceTargeted,
      distance: stored.distanceInput,
      maxRoutes: stored.maxRoutesInput,
      waypoints: points.waypoints,
      roadAvoidance: stored.roadAvoidance,
    }),
    [
      loop,
      stored.distanceTargeted,
      stored.distanceInput,
      stored.maxRoutesInput,
      points.waypoints,
      stored.roadAvoidance,
    ],
  );

  return {
    ...stored,
    ...points,
    snapshot,
    switchShape,
    /** 距離の目標を送るか（周回の間はいつも送る）。 */
    distanceTargeted: targetsDistance({ loop, distanceTargeted: stored.distanceTargeted }),
  };
}

export type GenerationConditionsState = ReturnType<typeof useGenerationConditions>;
