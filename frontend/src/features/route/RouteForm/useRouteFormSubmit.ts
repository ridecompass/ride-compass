import { useTranslations } from "next-intl";
import { useCallback, useState } from "react";

interface UseRouteFormSubmitOptions {
  /** 周回か（終点を出発地にする）。 */
  loop: boolean;
  /** 距離の目標を決めているか。 */
  distanceTargeted: boolean;
  waypointCount: number;
  /** 目的地を置いてあるか（周回の間は数えない）。 */
  destinationSet: boolean;
}

interface UseRouteFormSubmitResult {
  /** 生成できない理由（周回で距離の目標も経由地も無く作るものが無い・周回を外して目的地が無い）。生成結果の
   * 失敗と同じ窓で出す——押した場所とは別のどこかに出ると見落とすため。 */
  error: string | null;
  /** 検証し、通ったかを返す。通らなければ理由を`error`に置く。 */
  check: () => boolean;
  clear: () => void;
}

/** 「ルート生成」ボタン（「ルート設定」見出し行の`GenerateRouteActions.tsx`）から呼ぶ検証。距離・候補数は確かめない——
 * 入力がルーラー・件数の選び手で、保存値も読むときに範囲の外を捨てる（`features/route/useGenerationConditions.ts`）ので、
 * 範囲の外の値は作れない。 */
export function useRouteFormSubmit({
  loop,
  distanceTargeted,
  waypointCount,
  destinationSet,
}: UseRouteFormSubmitOptions): UseRouteFormSubmitResult {
  const t = useTranslations();
  const [error, setError] = useState<string | null>(null);

  function check() {
    if (loop && !distanceTargeted && waypointCount === 0) {
      setError(t("route.formSubmit.nothingToMake"));
      return false;
    }
    if (!loop && !destinationSet) {
      setError(t("route.formSubmit.noDestination"));
      return false;
    }
    setError(null);
    return true;
  }

  const clear = useCallback(() => setError(null), []);

  return { error, check, clear };
}
