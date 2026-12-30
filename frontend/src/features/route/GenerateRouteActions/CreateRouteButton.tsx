"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { Button, buttonVariants } from "@/components/ui/Button/Button";
import { Spinner } from "@/components/ui/Spinner/Spinner";
import { CONDITIONS_DIRTY_TEXT, type useRouteGeneration } from "@/features/route/useRouteGeneration";
import { cn } from "@/lib/cn";
import { conditionsDirtyMark } from "./conditionsDirtyMark";
import { MAP_OVERLAY_GROUP_LABELS } from "@/lib/mapDisplay/overlayGroups";

interface CreateRouteButtonProps {
  /** ボタンの左につなぐ、作るものの形の選び手。受けた`variant`で描き、押せない間もボタンと同じ形にそろえる。 */
  shape: (variant: "primary" | "secondary") => ReactNode;
  generation: Pick<
    ReturnType<typeof useRouteGeneration>,
    "blocked" | "conditionsDirty" | "running" | "progressLabel" | "elapsedLabel" | "showResult" | "submit"
  >;
}

/**
 * 「ルート生成」。今の条件で作れない間は押せなくし、つないだ形の選び手ごと塗りの無い形にする（片方だけ薄い青だと1つのボタンに見えない。
 * 形は押せないときも選べる）。理由は書かない（見れば分かる）。
 * 条件を変えている本人は設定の側を見ているので、候補を作ったあとに条件を変えたら、押すべきこのボタンの角に印を付けて知らせる。
 * 作っている間は、枠と区切りの位置を変えずに、左を回る輪と経過の秒、右を「結果を表示」に替える。見せられるルートがそろうまでは押せない。
 */
export default function CreateRouteButton({ generation, shape }: CreateRouteButtonProps) {
  const t = useTranslations();
  const { running, showResult } = generation;
  const disabled = running ? showResult === null : generation.blocked !== null;
  const variant = disabled ? "secondary" : "primary";
  const dirty = conditionsDirtyMark(generation.conditionsDirty, t("route.generate.name"));
  if (running) {
    return (
      <div className="flex items-center">
        {/* 押す前の中身を見えないまま残し、枠の幅を保つ。 */}
        <div className="relative flex">
          <div className="invisible flex">{shape(variant)}</div>
          <span
            role="timer"
            aria-label={generation.progressLabel}
            className={cn(
              buttonVariants({ variant, size: "lg" }),
              "absolute inset-0 min-w-0 cursor-default rounded-r-none px-0 font-bold tabular-nums",
              disabled ? "border-r-0 text-accent-text" : "border-r-white/40",
            )}
          >
            <Spinner size={16} />
            {generation.elapsedLabel}
          </span>
        </div>
        <Button
          variant={variant}
          size="lg"
          className="rounded-l-none font-bold"
          disabled={disabled}
          onClick={() => showResult?.()}
          aria-label={t("route.generation.showResult")}
          usage={t("route.generation.showResultUsage")}
        >
          <span className="invisible">{t("route.generate.name")}</span>
          <span className="absolute inset-0 grid place-items-center">{t("route.generation.showResult")}</span>
        </Button>
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-1 items-center justify-end">
      {shape(variant)}
      <Button
        variant={variant}
        size="lg"
        className={cn(dirty.className, "min-w-0 rounded-l-none font-bold whitespace-nowrap")}
        disabled={disabled}
        onClick={() => void generation.submit()}
        aria-label={dirty["aria-label"]}
        usage={t("route.generate.usage", {
          dirty: String(generation.conditionsDirty),
          dirtyText: CONDITIONS_DIRTY_TEXT,
          road: MAP_OVERLAY_GROUP_LABELS.road,
          outcome: t("route.outcome.list"),
        })}
      >
        {dirty.dot}
        {t("route.generate.name")}
      </Button>
    </div>
  );
}
