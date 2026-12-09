"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/Button/Button";
import { Dot } from "@/components/ui/Dot/Dot";
import { Spinner } from "@/components/ui/Spinner/Spinner";
import { weight } from "@/components/ui/Text/Text";
import { CONDITIONS_DIRTY_TEXT, type useRouteGeneration } from "@/features/route/useRouteGeneration";
import { cn } from "@/lib/cn";

import { CancelGenerationButton } from "./GenerateRouteActions";

interface CreateRouteButtonProps {
  /** ボタンの右につなぐ、作り方の選択（距離）。受けた`variant`で描き、押せない間もボタンと同じ形にそろえる。作っている間は出さない。
   * 中身が自分の置き場を開くなら、この組の上の段に開く。 */
  option?: (variant: "primary" | "secondary") => ReactNode;
  generation: Pick<
    ReturnType<typeof useRouteGeneration>,
    "blocked" | "conditionsDirty" | "running" | "progressLabel" | "submit" | "cancel"
  >;
}

/**
 * スマホの条件の板の主役「ルート生成」。今の条件で作れない間は押せなくし、つないだ距離ごと塗りの無い形にする（片方だけ薄い青だと
 * 1つのボタンに見えない。距離は押せないときも選べる）。理由は書かない（見れば分かる）。
 * 作っている間は、文字を進み方に替え、隣に「やめる」を出す。
 */
export default function CreateRouteButton({ generation, option }: CreateRouteButtonProps) {
  const t = useTranslations();
  const { blocked, running } = generation;
  // 作っている間は、押した新しい条件で作り直しているので、変えたことを知らせない。
  const showDirty = generation.conditionsDirty && !running;
  const label = running ? (generation.progressLabel ?? t("route.generate.name")) : t("route.generate.name");
  const disabled = blocked !== null && !running;
  const variant = disabled ? "secondary" : "primary";
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end">
      <Button
        variant={variant}
        size="lg"
        className={cn("relative min-w-0 whitespace-nowrap", weight.bold, option && !running && "rounded-r-none")}
        disabled={disabled}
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
      {!running && option?.(variant)}
      <span className="ml-2 flex empty:hidden">
        <CancelGenerationButton generation={generation} />
      </span>
    </div>
  );
}
