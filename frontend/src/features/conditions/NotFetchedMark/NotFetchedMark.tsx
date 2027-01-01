"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/Button/Button";
import { NotFetchedIcon } from "@/components/ui/icons/lucideIcons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";

/** 上の帯の印から開く、詳しく見る小窓の形（警報の内訳・取得できない理由）。 */
export const HEADER_DETAIL_PROPS = {
  layer: "header",
  tone: "notice",
  scroll: true,
  className: "max-w-[min(90vw,20rem)]",
  side: "bottom",
  align: "end",
} as const;

/**
 * 取得に失敗している間だけ上の帯に出す「未取得」の印。無いと断定せず、取れていないことだけを短い文字で出し、何が取れていないか・
 * 理由は押して開く小窓（`children`）に出す。`label`は印の文字を受けて、読み上げの名前を返す。
 */
export function NotFetchedMark({
  label,
  usage,
  children,
}: {
  label: (mark: string) => string;
  usage: string;
  children: ReactNode;
}) {
  const mark = useTranslations("conditions.warning")("notFetchedMark");
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" className="text-danger-text" aria-label={label(mark)} usage={usage}>
          <NotFetchedIcon />
          {/* 走りの帯に収まらない間は、絵だけにする（名前は読み上げが持つ）。 */}
          <span className="group-data-[cramped=true]/fit:sr-only">{mark}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent {...HEADER_DETAIL_PROPS}>{children}</PopoverContent>
    </Popover>
  );
}
