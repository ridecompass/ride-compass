import { useTranslations } from "next-intl";
import { useCallback } from "react";

import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { formatAlongDistance } from "@/lib/geoDistance";
import { costAxisLabel } from "@/lib/routePenalty";
import { vocabulary } from "@/types/generated/vocabulary";
import type { HardSpot } from "@/types/route";

/** 難所の名前（費用の軸の語）と、どれだけか（登坂は上る高さと最大の勾配、停止は数、ほかは長さ）を書く関数。 */
export function useHardSpotWords(): (spot: HardSpot) => { name: string; amount: string } {
  const t = useTranslations("route.edit");
  const catalog = useCostAxisCatalog();
  return useCallback(
    (spot) => {
      const name = costAxisLabel(catalog, spot.axis_id);
      if (spot.axis_id === vocabulary.climbAxisId) {
        const [up, grade] = [spot.elevation_gain_m, spot.steepest_percent].map((value) => String(Math.round(value)));
        return { name, amount: t("climb", { up, grade }) };
      }
      if (spot.axis_id === vocabulary.stoppingAxisId && spot.stop_count > 0)
        return { name, amount: t("stops", { count: String(spot.stop_count) }) };
      return { name, amount: formatAlongDistance((spot.end_km - spot.start_km) * 1000) };
    },
    [catalog, t],
  );
}
