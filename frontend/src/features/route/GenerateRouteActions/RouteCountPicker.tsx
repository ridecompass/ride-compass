"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { Button } from "@/components/ui/Button/Button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import { DisclosureMark } from "@/components/ui/icons/marks";

const ROUTE_COUNTS = Array.from(
  { length: routeGenerateConfig.max_routes - routeGenerateConfig.min_routes + 1 },
  (_, i) => routeGenerateConfig.min_routes + i,
);

/** 一度に作る候補の数の選び手（「8件」と開閉の印。押すと件数を並べた小窓を開き、選ぶと閉じる）。`routeCount`は入力のままの文字列で
 * 受け取り、文字列で上げる。 */
export default function RouteCountPicker({
  routeCount,
}: {
  routeCount: Pick<GenerationConditionsState, "maxRoutesInput" | "setMaxRoutesInput">;
}) {
  const t = useTranslations();
  const [choosingCount, setChoosingCount] = useState(false);
  return (
    <Popover open={choosingCount} onOpenChange={setChoosingCount}>
      <PopoverTrigger asChild>
        {/* 今の数を出す選び手なので、数を文字で出す（5-1 の「画面の値を名前に含む操作」）。 */}
        <Button
          size="sm"
          className="tabular-nums"
          aria-label={t("route.generate.countWithValue", { count: routeCount.maxRoutesInput })}
          usage={t("route.generate.countUsage")}
        >
          {t("route.generate.countValue", { count: routeCount.maxRoutesInput })}
          <DisclosureMark className="text-muted" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="px-1.5 py-1.5" side="bottom" align="end" aria-label={t("route.generate.chooseCount")}>
        <ToggleGroup
          variant="chips"
          className="grid w-max grid-cols-5"
          value={routeCount.maxRoutesInput}
          onValueChange={(count) => {
            routeCount.setMaxRoutesInput(count);
            setChoosingCount(false);
          }}
          aria-label={t("route.generate.count")}
          usage={t("route.generate.chooseCountUsage")}
        >
          {ROUTE_COUNTS.map((count) => (
            <ToggleGroupItem
              key={count}
              value={String(count)}
              className="justify-center tabular-nums"
              aria-label={t("route.generate.countValue", { count: String(count) })}
            >
              {count}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </PopoverContent>
    </Popover>
  );
}
