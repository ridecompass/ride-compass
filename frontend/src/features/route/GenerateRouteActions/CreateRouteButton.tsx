"use client";

import { useTranslations } from "next-intl";
import { useId } from "react";

import { Button } from "@/components/ui/Button/Button";
import { dotVariants } from "@/components/ui/Dot/Dot";
import { Spinner } from "@/components/ui/Spinner/Spinner";
import { textVariants } from "@/components/ui/Text/Text";
import { CONDITIONS_DIRTY_TEXT, type useRouteGeneration } from "@/features/route/useRouteGeneration";
import { cn } from "@/lib/cn";

interface CreateRouteButtonProps {
  generation: Pick<
    ReturnType<typeof useRouteGeneration>,
    "blocked" | "conditionsDirty" | "running" | "progressLabel" | "submit"
  >;
}

/**
 * スマホの条件の板の主役「ルートを作る」。今の条件で作れない間は押せなくし、理由をボタンの下の一行に出す（ボタンの文字は
 * 変えない）。作っている間は、文字を進み方に替える。
 */
export default function CreateRouteButton({ generation }: CreateRouteButtonProps) {
  const t = useTranslations();
  const reasonId = useId();
  const { blocked, running } = generation;
  // 作っている間は、押した新しい条件で作り直しているので、変えたことを知らせない。
  const showDirty = generation.conditionsDirty && !running;
  const label = running ? (generation.progressLabel ?? t("route.createRoute.name")) : t("route.createRoute.name");
  return (
    <div className="flex min-w-0 flex-1 flex-col items-stretch gap-1">
      <Button
        variant="primary"
        className="relative min-h-11 w-full rounded-full text-[15px] font-bold whitespace-nowrap"
        disabled={blocked !== null && !running}
        aria-describedby={blocked === null ? undefined : reasonId}
        aria-label={
          showDirty ? t("route.createRoute.nameDirty", { dirty: CONDITIONS_DIRTY_TEXT, name: label }) : undefined
        }
        onClick={() => void generation.submit()}
        usage={t("route.createRoute.usage")}
      >
        {showDirty && (
          <span
            aria-hidden="true"
            className={cn(
              dotVariants({ tone: "warning" }),
              "absolute -top-0.5 -right-0.5 ring-2 ring-[var(--color-surface)]",
            )}
          />
        )}
        {running && <Spinner size={18} />}
        {label}
      </Button>
      {blocked !== null && !running && (
        <p id={reasonId} className={cn(textVariants({ variant: "note" }), "text-center text-[12px]")}>
          {t(`route.createRoute.blocked.${blocked}`)}
        </p>
      )}
    </div>
  );
}
