"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { Button } from "@/components/ui/Button/Button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { RadioMark, ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import type { CandidateSort } from "@/features/route/routeTabLabel";

// 試作: 並べ替えの操作の形の案（並べ替えの操作の形を決める問いの見本）。形が決まったら1つに絞る。
const SORTS = ["recommended", "duration", "burden", "distance"] as const satisfies readonly CandidateSort[];

/** 試作の形の切り替え（localStorage の`ridecompass:sort-ui-prototype`）。a: カードの上の切り替え、b: カードの上の並びのボタン、c: 見出しの行のボタン。 */
export function sortUiVariant(): "a" | "b" | "c" {
  if (typeof window === "undefined") return "a";
  const value = window.localStorage.getItem("ridecompass:sort-ui-prototype");
  return value === "b" || value === "c" ? value : "a";
}

interface CandidateSortControlProps {
  sort: CandidateSort;
  onSort: (sort: CandidateSort) => void;
}

/** 案a: カードの上に、4つの並べ方を横に並べた切り替え。 */
export function CandidateSortToggle({ sort, onSort }: CandidateSortControlProps) {
  const t = useTranslations("route.outcome.sort");
  return (
    <ToggleGroup
      variant="compact"
      value={sort}
      onValueChange={(value) => onSort(value as CandidateSort)}
      aria-label={t("label")}
      usage={t("usage")}
      className="self-start"
    >
      {SORTS.map((key) => (
        <ToggleGroupItem key={key} value={key}>
          {t(key)}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** 案b・c: 今の並べ方を書いたボタンを押すと、4つの並べ方の小窓が開く。 */
export function CandidateSortMenu({ sort, onSort }: CandidateSortControlProps) {
  const t = useTranslations("route.outcome.sort");
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="text" size="sm" usage={t("usage")} aria-label={t("label")}>
          {t("current", { order: t(sort) })} ▾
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
              {t(key)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </PopoverContent>
    </Popover>
  );
}
