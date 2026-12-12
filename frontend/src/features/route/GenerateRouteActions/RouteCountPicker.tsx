"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { Button } from "@/components/ui/Button/Button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import { DisclosureMark } from "@/components/ui/icons/marks";
import { cn } from "@/lib/cn";

const ROUTE_COUNTS = Array.from(
  { length: routeGenerateConfig.max_routes - routeGenerateConfig.min_routes + 1 },
  (_, i) => routeGenerateConfig.min_routes + i,
);

/** 一度に作る候補の数の選び手（「8件」と開閉の印。押すと件数を並べた小窓を開き、選ぶと閉じる）。`routeCount`は入力のままの文字列で
 * 受け取り、文字列で上げる。`named`は、隣の部品から何の数か読めない置き場で、数の前に名前を付けて「候補 8件」と出す。`chip`は、値の札
 * （`components/ValueChip/ValueChip.tsx: ValueChip`）の並びに置くとき、札と同じ大きさにする。 */
export default function RouteCountPicker({
  routeCount,
  named = false,
  chip = false,
}: {
  routeCount: Pick<GenerationConditionsState, "maxRoutesInput" | "setMaxRoutesInput">;
  named?: boolean;
  chip?: boolean;
}) {
  const t = useTranslations();
  const [choosingCount, setChoosingCount] = useState(false);
  return (
    <Popover open={choosingCount} onOpenChange={setChoosingCount}>
      <PopoverTrigger asChild>
        {/* 今の数を出す選び手なので、数を文字で出す（5-1 の「画面の値を名前に含む操作」）。名前を付けて出すときは、見える文がそのまま
            何の数かを言うので、読み上げの名前も見える文にそろえる。 */}
        <Button
          size={chip ? "md" : "sm"}
          className={cn("tabular-nums", chip && "flex-none gap-1 px-2")}
          aria-label={named ? undefined : t("route.generate.countWithValue", { count: routeCount.maxRoutesInput })}
          usage={t("route.generate.countUsage")}
        >
          {t(named ? "route.generate.countNamedValue" : "route.generate.countValue", {
            count: routeCount.maxRoutesInput,
          })}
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
