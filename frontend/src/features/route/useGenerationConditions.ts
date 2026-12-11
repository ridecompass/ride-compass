"use client";

import { useCallback } from "react";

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
 * 生成の条件（「ルート設定」の入力）: 端末に保存する条件と地点（出発地以外）を合わせて返し、形の切り替えを持つ。
 */
export function useGenerationConditions({ onOriginPlace, originLocated }: GenerationConditionsInputs) {
  const { setLoop, ...stored } = useStoredConditions();
  const { clearChosenPoint, ...points } = usePointPlacement({
    loop: stored.loop,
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

  return { ...stored, ...points, switchShape };
}

export type GenerationConditionsState = ReturnType<typeof useGenerationConditions>;
