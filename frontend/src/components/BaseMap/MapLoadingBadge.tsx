"use client";

import { useTranslations } from "next-intl";

import { cardVariants } from "@/components/ui/Card/Card";
import { Spinner } from "@/components/ui/Spinner/Spinner";
import { textVariants } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";

/**
 * 基礎地図が描けるまで地図の中央に出す札。透けるので、描けた分のタイルは札の周りに見える。`compact`は小さな地図（全体図）向けで、
 * 輪だけを見せる（文は読み上げにだけ出す）。読む文の無い`compact`は、知らせの帯を付けずに丸い札にする。
 */
export function MapLoadingBadge({ label, compact = false }: { label?: string; compact?: boolean }) {
  const t = useTranslations("map.load");
  return (
    <div className="pointer-events-none absolute inset-0 z-5 flex items-center justify-center">
      <div
        role="status"
        className={cn(
          "flex items-center gap-2",
          compact
            ? "rounded-full bg-notice p-1.5 shadow-float"
            : cn(cardVariants({ variant: "notice" }), "px-3 py-1.5"),
        )}
      >
        <Spinner size={compact ? 16 : 20} className="text-accent-text" />
        <span className={compact ? "sr-only" : cn(textVariants({ variant: "hint" }), "text-foreground")}>
          {label ?? t("loading")}
        </span>
      </div>
    </div>
  );
}
