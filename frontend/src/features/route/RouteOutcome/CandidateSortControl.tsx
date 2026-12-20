"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { Button } from "@/components/ui/Button/Button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { textVariants } from "@/components/ui/Text/Text";
import { RadioMark, ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { distanceWord } from "@/features/route/RouteOutcome/CandidateCardFigures";
import { ordersPerKm, type CandidateSort } from "@/features/route/routeTabLabel";
import type { RouteCandidate } from "@/types/route";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";

const SORTS = ["recommended", "duration", "burden", "distance"] as const satisfies readonly CandidateSort[];

interface CandidateSortMenuProps {
  sort: CandidateSort;
  onSort: (sort: CandidateSort) => void;
  /** 距離で並べるときの基準（周回で頼んだ距離。null なら短い順）。 */
  distanceGoalKm: number | null;
  /** 生成した候補の形（おすすめ順の比べ方の説明を選ぶ）。 */
  kind: RouteCandidate["kind"];
}

/** 生成した候補の並べ方。今の並べ方を書いたボタンを押すと、並べ方を選ぶ小さな一覧が開く。 */
export function CandidateSortMenu({ sort, onSort, distanceGoalKm, kind }: CandidateSortMenuProps) {
  const t = useTranslations("route.outcome.sort");
  const [open, setOpen] = useState(false);
  const nameOf = (key: CandidateSort) => t(key === "distance" ? `distance.${distanceWord(distanceGoalKm)}` : key);
  const perKm = ordersPerKm(kind);
  const orderWording = routeGenerateConfig.candidate_order_wording[perKm ? "loop" : "destination"];
  // 1kmあたりで並べている間は、カードの2行目の単位をボタンの名前に添える（何の値かは小窓の説明に書く）。
  const current =
    sort === "recommended" && perKm
      ? t("currentWithUnit", { order: nameOf(sort), unit: t("figure.unit") })
      : t("current", { order: nameOf(sort) });
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="text" size="sm" usage={t("usage")} aria-label={t("label")}>
          {current} ▾
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-1.5" side="bottom" align="start">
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
            <ToggleGroupItem
              key={key}
              value={key}
              aria-label={nameOf(key)}
              aria-description={key === "recommended" ? orderWording : undefined}
            >
              <RadioMark />
              <span className="flex min-w-0 flex-col">
                <span>{nameOf(key)}</span>
                {key === "recommended" && <span className={textVariants({ variant: "hint" })}>{orderWording}</span>}
              </span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </PopoverContent>
    </Popover>
  );
}
