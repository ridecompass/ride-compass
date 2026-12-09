"use client";

import { useTranslations } from "next-intl";
import { useId } from "react";

import { Button } from "@/components/ui/Button/Button";
import { Dot } from "@/components/ui/Dot/Dot";
import { Spinner } from "@/components/ui/Spinner/Spinner";
import { textVariants, weight } from "@/components/ui/Text/Text";
import { CONDITIONS_DIRTY_TEXT, type useRouteGeneration } from "@/features/route/useRouteGeneration";
import { cn } from "@/lib/cn";
import { shape } from "@/components/ui/surface";

import { CancelGenerationButton } from "./GenerateRouteActions";

interface CreateRouteButtonProps {
  generation: Pick<
    ReturnType<typeof useRouteGeneration>,
    "blocked" | "conditionsDirty" | "running" | "progressLabel" | "submit" | "cancel"
  >;
}

/**
 * スマホの条件の板の主役「ルートを作る」。今の条件で作れない間は押せなくし、理由をボタンの下の一行に出す（ボタンの文字は
 * 変えない）。作っている間は、文字を進み方に替え、隣に「やめる」を出す。
 */
export default function CreateRouteButton({ generation }: CreateRouteButtonProps) {
  const t = useTranslations();
  const reasonId = useId();
  const { blocked, running } = generation;
  // 作れない理由（作っている間は出さない）。押せなくするのも、理由を読み上げに結ぶのも、この間だけ。
  const reason = blocked !== null && !running ? blocked : null;
  // 作っている間は、押した新しい条件で作り直しているので、変えたことを知らせない。
  const showDirty = generation.conditionsDirty && !running;
  const label = running ? (generation.progressLabel ?? t("route.createRoute.name")) : t("route.createRoute.name");
  return (
    <div className="flex min-w-0 flex-1 flex-col items-stretch gap-1">
      <div className="flex gap-2">
        <Button
          variant="primary"
          className={cn("relative min-w-0 flex-1 whitespace-nowrap", shape.pill, weight.bold)}
          disabled={reason !== null}
          aria-describedby={reason === null ? undefined : reasonId}
          aria-label={
            showDirty ? t("route.createRoute.nameDirty", { dirty: CONDITIONS_DIRTY_TEXT, name: label }) : undefined
          }
          onClick={() => void generation.submit()}
          usage={t("route.createRoute.usage")}
        >
          {showDirty && <Dot tone="warning" placement="corner" aria-hidden="true" />}
          {running && <Spinner size={18} />}
          {label}
        </Button>
        <CancelGenerationButton generation={generation} />
      </div>
      {reason !== null && (
        <p id={reasonId} className={cn(textVariants({ variant: "note" }), "text-center")}>
          {t(`route.createRoute.blocked.${reason}`)}
        </p>
      )}
    </div>
  );
}
