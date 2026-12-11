"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/Button/Button";
import { Dot } from "@/components/ui/Dot/Dot";
import { Spinner } from "@/components/ui/Spinner/Spinner";
import { CONDITIONS_DIRTY_TEXT, type useRouteGeneration } from "@/features/route/useRouteGeneration";
import { cn } from "@/lib/cn";
import { MAP_OVERLAY_GROUP_LABELS } from "@/lib/mapDisplay/overlayGroups";

interface CreateRouteButtonProps {
  /** ボタンの左につなぐ、作るものの形の選び手。受けた`variant`で描き、押せない間もボタンと同じ形にそろえる。作っている間は出さない。 */
  shape?: (variant: "primary" | "secondary") => ReactNode;
  /** 条件を変えたことを、角の印と読み上げの名前で知らせるか。同じことを言う文をすぐ隣に置く呼ぶ側は外す（知らせが重なる）。 */
  markDirty?: boolean;
  generation: Pick<
    ReturnType<typeof useRouteGeneration>,
    "blocked" | "conditionsDirty" | "running" | "progressLabel" | "submit" | "cancel"
  >;
}

/**
 * 「ルート生成」。今の条件で作れない間は押せなくし、つないだ形の選び手ごと塗りの無い形にする（片方だけ薄い青だと1つのボタンに見えない。
 * 形は押せないときも選べる）。理由は書かない（見れば分かる）。
 * 条件を変えている本人は設定の側を見ているので、候補を作ったあとに条件を変えたら、押すべきこのボタンの角に印を付けて知らせる
 * （`markDirty`で外せる）。
 * 作っている間は、押したことが分かるよう形を回る輪に、文字を進み方に替え、隣に「キャンセル」を出す（結果は別の所に出るので、
 * 押した所で知らせる）。
 */
export default function CreateRouteButton({ generation, shape, markDirty = true }: CreateRouteButtonProps) {
  const t = useTranslations();
  const disabled = generation.blocked !== null && !generation.running;
  const variant = disabled ? "secondary" : "primary";
  const showDirty = markDirty && generation.conditionsDirty;
  const joined = shape !== undefined && !generation.running;
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end">
      {joined && shape(variant)}
      <Button
        variant={variant}
        size="lg"
        className={cn("relative min-w-0 whitespace-nowrap font-bold", joined && "rounded-l-none")}
        disabled={disabled}
        onClick={() => void generation.submit()}
        aria-label={showDirty ? t("route.generate.nameDirty", { dirty: CONDITIONS_DIRTY_TEXT }) : undefined}
        usage={t("route.generate.usage", {
          dirty: String(generation.conditionsDirty),
          dirtyText: CONDITIONS_DIRTY_TEXT,
          road: MAP_OVERLAY_GROUP_LABELS.road,
          outcome: t("route.outcome.list"),
        })}
      >
        {showDirty && <Dot tone="warning" placement="corner" aria-hidden="true" />}
        {generation.running && <Spinner size={18} />}
        {generation.progressLabel ?? t("route.generate.name")}
      </Button>
      {generation.running && (
        <Button
          className="ml-2 whitespace-nowrap"
          onClick={generation.cancel}
          usage={t("route.generation.cancelUsage")}
        >
          {t("route.generation.cancel")}
        </Button>
      )}
    </div>
  );
}
