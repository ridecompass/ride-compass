"use client";

import { useEffect, useEffectEvent, useState } from "react";

import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { errorMessage } from "@/lib/apiError";
import { getQueryClient } from "@/lib/queryClient";
import { myRideQuery, type RideDetail } from "@/services/accountApi";

type RiddenRoute = NonNullable<RideDetail["route"]>;

/** 地図の画面の URL で、もう一度走るルートを持つ走行ログの id を渡す欄。 */
const RIDE_PARAM = "ride";

/** 走行ログ`rideId`のルートを地図の画面で開く URL。 */
export const rideAgainHref = (rideId: string) => `/?${new URLSearchParams({ [RIDE_PARAM]: rideId })}`;

/** URL が名指す走行ログのルートを、画面を開いたときに1度だけ出す。ルートの両端を生成の条件に置いてから、同じ道のまま今の条件で
 * 評価し直すよう頼む。`ready`が偽の間（ログインと同意が済むまで）は待つ。 */
export function useRideAgain({
  ready,
  isRiding,
  conditions,
  onRideAgain,
  onFailed,
}: {
  ready: boolean;
  /** 案内している（休んでいる・開いたときに続きから戻す）走りがあるか。あれば、案内しているルートを替えないよう何もしない。 */
  isRiding: () => boolean;
  conditions: Pick<GenerationConditionsState, "switchShape" | "placePoint">;
  /** 両端を置いた条件で、道の並び`edgeIds`を評価し直す。 */
  onRideAgain: (edgeIds: string[]) => void;
  /** 走行ログを読めなかった。 */
  onFailed: (message: string) => void;
}) {
  // 送る条件は今の費用の軸に揃えるので、軸の一覧の取得が決着するまで待つ。
  const catalog = useCostAxisCatalog();
  const settled = catalog.loaded || catalog.failed;
  const [ridden, setRidden] = useState<RiddenRoute | null>(null);

  const show = useEffectEvent((route: RiddenRoute) => {
    const { origin, destination } = route;
    conditions.switchShape(destination === null);
    if (destination !== null) conditions.placePoint("destination", destination, null, null);
    conditions.placePoint("origin", origin, null, null);
    setRidden(route);
  });
  const riding = useEffectEvent(() => isRiding());
  const fail = useEffectEvent((error: unknown) => onFailed(errorMessage(error)));
  useEffect(() => {
    if (!ready || !settled) return;
    const rideId = new URLSearchParams(window.location.search).get(RIDE_PARAM);
    if (rideId === null) return;
    // 読み直したときに、もう一度出さない。
    window.history.replaceState(null, "", window.location.pathname);
    if (riding()) return;
    getQueryClient()
      .ensureQueryData(myRideQuery(rideId))
      .then(({ route }) => {
        if (route !== null) show(route);
      }, fail);
  }, [ready, settled]);

  // 両端を置いた条件は次の描画で揃うので、頼むのはそのあと。
  const ask = useEffectEvent((edgeIds: string[]) => onRideAgain(edgeIds));
  useEffect(() => {
    if (ridden !== null) ask(ridden.edge_ids);
  }, [ridden]);
}
