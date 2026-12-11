"use client";

import { useCallback, useMemo } from "react";

import {
  targetsDistance,
  type CourseConditions,
  type GenerationConditionsSnapshot,
} from "@/features/route/savedConditions";
import { usePointPlacement } from "@/features/route/usePointPlacement";
import { useStoredConditions } from "@/features/route/useStoredConditions";
import type { Coordinates } from "@/types/route";

/** 形の項目ごとに入れ方を呼ぶ。入れ方の表は形と同じキーを全部持つ型なので、形に項目を足すと入れ方が要る。 */
function applyEachField<T extends object>(apply: { [K in keyof T]-?: (value: T[K]) => void }, value: T) {
  for (const key in apply) apply[key](value[key]);
}

interface GenerationConditionsInputs {
  /** 地図で出発地を置いたとき（出発地は位置の取得と同じ持ち主が持つ）。 */
  onOriginPlace: (point: Coordinates) => void;
  /** 出発地が分かっているか（取れたか、手で置いたか）。 */
  originLocated: boolean;
}

/**
 * 生成の条件（「ルート設定」の入力）: 端末に保存する条件と地点（出発地以外）を合わせ、いまの条件を1つの形で返し、
 * 形の切り替えと保存したコースでの入れ替えを持つ。
 */
export function useGenerationConditions({ onOriginPlace, originLocated }: GenerationConditionsInputs) {
  const stored = useStoredConditions();
  const { loop, setLoop, setDistanceTargeted, setDistanceInput, setMaxRoutesInput } = stored;
  const { placedDestination, setWaypoints, setDestination, clearChosenPoint, ...points } = usePointPlacement({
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

  // いまの条件を1つの形で返す（保存・生成の入力・保存の説明はこれを読む）。
  const snapshot: GenerationConditionsSnapshot = useMemo(
    () => ({
      loop,
      distanceTargeted: stored.distanceTargeted,
      distance: stored.distanceInput,
      maxRoutes: stored.maxRoutesInput,
      waypoints: points.waypoints,
      destination: placedDestination,
      costPreference: stored.costPreference,
      roadAvoidance: stored.roadAvoidance,
    }),
    [
      loop,
      stored.distanceTargeted,
      stored.distanceInput,
      stored.maxRoutesInput,
      points.waypoints,
      placedDestination,
      stored.costPreference,
      stored.roadAvoidance,
    ],
  );

  // コースを入れ替える（保存したコースの呼び出し。出発地は位置の持ち主が受け取るので、呼び出し側が渡す）。負荷と道路は変えない。
  // 地点を入れ替えたので、選んでいる地点は既定に戻す。
  const restoreCourse = useCallback(
    (course: CourseConditions) => {
      applyEachField<CourseConditions>(
        {
          loop: setLoop,
          distanceTargeted: setDistanceTargeted,
          distance: setDistanceInput,
          maxRoutes: setMaxRoutesInput,
          waypoints: setWaypoints,
          destination: setDestination,
        },
        course,
      );
      clearChosenPoint();
    },
    [setLoop, setDistanceTargeted, setDistanceInput, setMaxRoutesInput, setWaypoints, setDestination, clearChosenPoint],
  );

  return {
    ...stored,
    ...points,
    setDestination,
    snapshot,
    restoreCourse,
    switchShape,
    /** 距離の目標を送るか（周回の間はいつも送る）。 */
    distanceTargeted: targetsDistance({ loop, distanceTargeted: stored.distanceTargeted }),
  };
}

export type GenerationConditionsState = ReturnType<typeof useGenerationConditions>;
