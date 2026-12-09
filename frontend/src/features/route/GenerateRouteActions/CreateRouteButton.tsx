"use client";

import { useTranslations } from "next-intl";
import { useId, type ReactNode } from "react";

import { Button } from "@/components/ui/Button/Button";
import { Spinner } from "@/components/ui/Spinner/Spinner";
import type { useRouteGeneration } from "@/features/route/useRouteGeneration";
import { cn } from "@/lib/cn";

import { CancelGenerationButton } from "./GenerateRouteActions";

interface CreateRouteButtonProps {
  /** ボタンの右につなぐ、作り方の選択（距離）。受けた`variant`で描き、押せない間もボタンと同じ形にそろえる。作っている間は出さない。
   * 中身が自分の置き場を開くなら、この組の上の段に開く。 */
  option?: (variant: "primary" | "secondary") => ReactNode;
  generation: Pick<
    ReturnType<typeof useRouteGeneration>,
    "blocked" | "changes" | "running" | "progressLabel" | "submit" | "cancel"
  >;
}

/**
 * スマホの条件の板の主役「ルート生成」。今の条件で作れない間は押せなくし、つないだ距離ごと塗りの無い形にする（片方だけ薄い青だと
 * 1つのボタンに見えない。距離は押せないときも選べる）。作れない理由は書かない（見れば分かる）。
 * 候補を出している間は「作り直す」になり、作ったときから条件を変えるまでは押せない（同じ条件で作っても同じ候補になる）。
 * その理由は見ても分からないので下に書く。作っている間は、文字を進み方に替え、隣に「やめる」を出す。
 */
export default function CreateRouteButton({ generation, option }: CreateRouteButtonProps) {
  const t = useTranslations();
  const { blocked, changes, running } = generation;
  const hintId = useId();
  const unchanged = changes !== null && changes.length === 0 && !running;
  const name = changes === null ? t("route.generate.name") : t("route.createRoute.remake");
  const label = running ? (generation.progressLabel ?? name) : name;
  const disabled = (blocked !== null || unchanged) && !running;
  const variant = disabled ? "secondary" : "primary";
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end">
      <Button
        variant={variant}
        size="lg"
        className={cn("min-w-0 whitespace-nowrap", "font-bold", option && !running && "rounded-r-none")}
        disabled={disabled}
        aria-describedby={unchanged ? hintId : undefined}
        onClick={() => void generation.submit()}
        usage={t("route.createRoute.usage")}
      >
        {running && <Spinner size={18} />}
        {label}
      </Button>
      {!running && option?.(variant)}
      <span className="ml-2 flex empty:hidden">
        <CancelGenerationButton generation={generation} />
      </span>
      {unchanged && (
        <p id={hintId} className={cn("text-hint", "basis-full pt-1 text-right text-muted")}>
          {t("route.createRoute.remakeBlocked")}
        </p>
      )}
    </div>
  );
}
