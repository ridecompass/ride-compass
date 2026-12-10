"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo } from "react";

import { useStoredState } from "@/hooks/useStoredState";
import { removeStoredValue } from "@/lib/safeStorage";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import {
  suggestedConditionName,
  withSavedCondition,
  type SavedCondition,
} from "@/features/route/savedConditions";
import type { Coordinates } from "@/types/route";

// 保存先はこの端末のブラウザの中だけ（ログイン無しで使え、別の端末とは共有しない）。
const SAVED_COURSES_STORAGE_KEY = "ridecompass:saved-courses";
// 負荷と道路も入れて保存していた前の鍵。読まずに消す。
const RETIRED_SAVED_CONDITIONS_STORAGE_KEY = "ridecompass:saved-conditions";

interface SavedConditionsInputs {
  conditions: GenerationConditionsState;
  /** いまの出発地（現在地か地図で置いた地点。位置が分からない間はnull）。 */
  origin: Coordinates | null;
  /** 出発地を地図で置いたか。 */
  originManual: boolean;
  /** 保存した出発地を地図で置いた出発地にする。 */
  onOriginPlace: (point: Coordinates) => void;
  /** 出発地を現在地へ戻す。 */
  onOriginFollowCurrent: () => void;
}

/** 名前を付けて保存したコースの一覧と、いまのコースの保存・呼び出し・削除。 */
export function useSavedConditions({
  conditions,
  origin,
  originManual,
  onOriginPlace,
  onOriginFollowCurrent,
}: SavedConditionsInputs) {
  const t = useTranslations("route.savedConditions");
  const [saved, setSaved] = useStoredState<SavedCondition[]>(SAVED_COURSES_STORAGE_KEY, t("storedName"), []);
  useEffect(() => removeStoredValue(RETIRED_SAVED_CONDITIONS_STORAGE_KEY), []);
  // 出発地は保存のときに固定するかを選ぶので、いまのコースには持たない。
  const { snapshot, restoreCourse } = conditions;
  // 保存する値に負荷と道路を混ぜないよう、コースの項目だけを取り出す。
  const current = useMemo(() => {
    const { loop, distanceTargeted, distance, maxRoutes, waypoints, destination } = snapshot;
    return { loop, distanceTargeted, distance, maxRoutes, waypoints, destination };
  }, [snapshot]);
  const suggestedName = suggestedConditionName(current);

  // 名前が空なら仮の名前で保存する。固定しない出発地は、呼び出した時の現在地から作る印（null）で保存する。
  const save = useCallback(
    (name: string, fixOrigin: boolean) => {
      const entry = { ...current, origin: fixOrigin ? origin : null, name: name.trim() || suggestedName };
      setSaved((prev) => withSavedCondition(prev, entry));
    },
    [current, origin, suggestedName, setSaved],
  );

  const recall = useCallback(
    (entry: SavedCondition) => {
      restoreCourse(entry);
      if (entry.origin !== null) onOriginPlace(entry.origin);
      else if (originManual) onOriginFollowCurrent();
    },
    [restoreCourse, onOriginPlace, onOriginFollowCurrent, originManual],
  );

  const remove = useCallback(
    (name: string) => setSaved((prev) => prev.filter((entry) => entry.name !== name)),
    [setSaved],
  );

  return { saved, current, suggestedName, save, recall, remove };
}
