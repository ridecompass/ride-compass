import { useTranslations } from "next-intl";
import { useCallback } from "react";

import type { WeakSpot } from "@/features/route/weakSpots";
import { useClientConfig } from "@/hooks/useClientConfig";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { formatAlongDistance } from "@/lib/geoDistance";
import { costAxisLabel } from "@/lib/routePenalty";
import { vocabulary } from "@/types/generated/vocabulary";

/**
 * 難所の名前と、どれだけか（登坂は上る高さと最大の勾配、停止は数、ほかは長さ）を書く関数。名前は、道の区分は画面の設定、負荷は
 * 費用の軸の語を引く（道の小窓・道のりのグラフと同じ語にする）。
 */
export function useWeakSpotWords(): (spot: WeakSpot) => { name: string; amount: string } {
  const t = useTranslations("route.edit");
  const { map_layers: layers } = useClientConfig().roadClasses;
  const catalog = useCostAxisCatalog();
  return useCallback(
    ({ axisId, roadClass, climb, stops, startKm, endKm }) => {
      const row = layers.find(({ id }) => id === roadClass?.layerId)?.classes.find(({ key }) => key === roadClass?.key);
      const name = axisId === null ? (row?.short_label ?? row?.label ?? "") : costAxisLabel(catalog, axisId);
      if (climb !== null)
        return {
          name,
          amount: t("climb", { up: String(Math.round(climb.upM)), grade: String(Math.round(climb.gradePercent)) }),
        };
      if (axisId === vocabulary.stoppingAxisId && stops > 0)
        return { name, amount: t("stops", { count: String(stops) }) };
      // 10m単位で書くので、それより短い所が「0m」にならないようにする。
      return { name, amount: formatAlongDistance(Math.max(10, (endKm - startKm) * 1000)) };
    },
    [layers, catalog, t],
  );
}
