import { useTranslations } from "next-intl";
import { useCallback } from "react";

import { formatAlongDistance } from "@/lib/geoDistance";
import type { HardSpot } from "@/types/route";

/** 難所の範囲の長さの語を書く関数。柵・エレベーター等の1か所だけなら空。ところどころにあるものは、難所の長さに読めない言い方にする。 */
export function useHardSpotAmount(): (spot: HardSpot) => string {
  const t = useTranslations("route.spot");
  return useCallback(
    ({ scattered, start_km, end_km }) => {
      if (start_km === end_km) return "";
      const length = formatAlongDistance((end_km - start_km) * 1000);
      return scattered ? t("within", { length }) : length;
    },
    [t],
  );
}
