"use client";

import { useTranslations } from "next-intl";

import { CloseButton } from "@/components/ui/Button/Button";
import type { useRouteGeneration } from "@/features/route/useRouteGeneration";
import { cn } from "@/lib/cn";

export interface GenerationStatusProps {
  generation: Pick<ReturnType<typeof useRouteGeneration>, "running" | "stageLabel" | "showResult" | "cancel">;
}

/** 作っている間に、「ルート生成」の行の左に出す、やめる ✕ と候補がどこまでできたか。 */
export default function GenerationStatus({ generation }: GenerationStatusProps) {
  const t = useTranslations("route.generation");
  if (!generation.running) return null;
  return (
    <>
      <CloseButton className="-ml-1.75" onClick={generation.cancel} aria-label={t("cancel")} usage={t("cancelUsage")} />
      <div className="flex min-w-0 flex-col leading-tight">
        <span className="text-heading font-bold">{t("searching")}</span>
        <span className={cn("text-caption", generation.showResult ? "text-accent-text" : "text-muted")}>
          {generation.stageLabel}
        </span>
      </div>
    </>
  );
}
