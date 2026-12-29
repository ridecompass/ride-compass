import { useTranslations } from "next-intl";
import { useCallback } from "react";

import { useClientConfig } from "@/hooks/useClientConfig";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { formatAlongDistance } from "@/lib/geoDistance";
import { costAxisLabel } from "@/lib/routePenalty";
import type { HardSpot } from "@/types/route";

/** 難所の名前（道の区分か、費用の軸の語）と、どれだけか（坂は上る高さと最大の勾配、ほかは長さ）を書く関数。 */
export function useHardSpotWords(): (spot: HardSpot) => { name: string; amount: string } {
  const t = useTranslations("route.spot");
  const catalog = useCostAxisCatalog();
  const { rows } = useClientConfig().roadClasses.avoidance;
  return useCallback(
    ({ kind, axis_id, road_class, start_km, end_km, elevation_gain_m, steepest_percent }) => {
      const row = rows.find(({ key }) => key === road_class);
      const [up, grade] = [elevation_gain_m, steepest_percent].map((value) => String(Math.round(value)));
      return {
        name: axis_id === null ? (row?.label ?? road_class ?? "") : costAxisLabel(catalog, axis_id),
        amount: kind === "climb" ? t("climb", { up, grade }) : formatAlongDistance((end_km - start_km) * 1000),
      };
    },
    [t, catalog, rows],
  );
}
