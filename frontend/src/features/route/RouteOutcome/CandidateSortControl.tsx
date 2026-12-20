"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { Button } from "@/components/ui/Button/Button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { RadioMark, ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { distanceWord } from "@/features/route/RouteOutcome/CandidateCardFigures";
import type { CandidateSort } from "@/features/route/routeTabLabel";

const SORTS = ["recommended", "duration", "burden", "distance"] as const satisfies readonly CandidateSort[];

interface CandidateSortMenuProps {
  sort: CandidateSort;
  onSort: (sort: CandidateSort) => void;
  /** 距離で並べるときの基準（周回で頼んだ距離。null なら短い順）。 */
  distanceGoalKm: number | null;
}

/** 生成した候補の並べ方。今の並べ方を書いたボタンを押すと、並べ方を選ぶ小さな一覧が開く。 */
export function CandidateSortMenu({ sort, onSort, distanceGoalKm }: CandidateSortMenuProps) {
  const t = useTranslations("route.outcome.sort");
  const [open, setOpen] = useState(false);
  const nameOf = (key: CandidateSort) => t(key === "distance" ? `distance.${distanceWord(distanceGoalKm)}` : key);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="text" size="sm" usage={t("usage")} aria-label={t("label")}>
          {t("current", { order: nameOf(sort) })} ▾
        </Button>
      </PopoverTrigger>
      <PopoverContent className="min-w-44 p-1.5" side="bottom" align="start">
        <ToggleGroup
          variant="radioList"
          value={sort}
          onValueChange={(value) => {
            onSort(value as CandidateSort);
            setOpen(false);
          }}
          aria-label={t("label")}
          usage={t("usage")}
        >
          {SORTS.map((key) => (
            <ToggleGroupItem key={key} value={key}>
              <RadioMark />
              {nameOf(key)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </PopoverContent>
    </Popover>
  );
}
