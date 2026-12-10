import { useTranslations } from "next-intl";
import { useCallback, useState } from "react";

interface UseRouteFormSubmitOptions {
  /** 周回か（終点を出発地にする）。 */
  loop: boolean;
  /** 目的地を置いてあるか（周回の間は数えない）。 */
  destinationSet: boolean;
}

/** 今の条件では作れない理由（目的地が無い）。作れるならnull。 */
type GenerationBlocked = "noDestination" | null;

interface UseRouteFormSubmitResult {
  /** 今の条件で作れない理由（押す前に分かる。スマホの「ルート生成」はこれで押せなくする）。 */
  blocked: GenerationBlocked;
  /** 生成できない理由（目的地へ向かうのに目的地が無い）。生成結果の
   * 失敗と同じ窓で出す——押した場所とは別のどこかに出ると見落とすため。 */
  error: string | null;
  /** 検証し、通ったかを返す。通らなければ理由を`error`に置く。 */
  check: () => boolean;
  clear: () => void;
}

/** 「ルート生成」ボタン（「ルート設定」見出し行の`GenerateRouteActions.tsx`）から呼ぶ検証。距離・候補数は確かめない——
 * 入力がルーラー・件数の選び手で、保存値も読むときに範囲の外を捨てる（`features/route/useGenerationConditions.ts`）ので、
 * 範囲の外の値は作れない。 */
export function useRouteFormSubmit({ loop, destinationSet }: UseRouteFormSubmitOptions): UseRouteFormSubmitResult {
  const t = useTranslations();
  const [error, setError] = useState<string | null>(null);

  const blocked: GenerationBlocked = !loop && !destinationSet ? "noDestination" : null;

  function check() {
    setError(
      blocked === null
        ? null
        : t(`route.formSubmit.${blocked}`, {
            destinationNeeded: t("route.formSubmit.destinationNeeded"),
            loop: t("route.shape.loop"),
          }),
    );
    return blocked === null;
  }

  const clear = useCallback(() => setError(null), []);

  return { blocked, error, check, clear };
}
