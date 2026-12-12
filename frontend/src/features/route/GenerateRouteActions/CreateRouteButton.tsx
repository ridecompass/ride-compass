"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { Button, CloseButton } from "@/components/ui/Button/Button";
import { Spinner } from "@/components/ui/Spinner/Spinner";
import { CONDITIONS_DIRTY_TEXT, type useRouteGeneration } from "@/features/route/useRouteGeneration";
import { cn } from "@/lib/cn";
import { conditionsDirtyMark } from "./conditionsDirtyMark";
import { MAP_OVERLAY_GROUP_LABELS } from "@/lib/mapDisplay/overlayGroups";

interface CreateRouteButtonProps {
  /** ボタンの左につなぐ、作るものの形の選び手。受けた`variant`で描き、押せない間もボタンと同じ形にそろえる。作っている間は出さない。 */
  shape?: (variant: "primary" | "secondary") => ReactNode;
  generation: Pick<
    ReturnType<typeof useRouteGeneration>,
    "blocked" | "conditionsDirty" | "running" | "progressLabel" | "progressShortLabel" | "submit" | "cancel"
  >;
}

/**
 * 「ルート生成」。今の条件で作れない間は押せなくし、つないだ形の選び手ごと塗りの無い形にする（片方だけ薄い青だと1つのボタンに見えない。
 * 形は押せないときも選べる）。理由は書かない（見れば分かる）。
 * 条件を変えている本人は設定の側を見ているので、候補を作ったあとに条件を変えたら、押すべきこのボタンの角に印を付けて知らせる。
 * 作っている間は、押したことが分かるよう形を回る輪に、文字を経過の秒に替え、隣に「キャンセル」の ✕ を出す（結果は別の所に出るので、
 * 押した所で知らせる）。狭い行でも隣の操作と1段に収まるよう、作っている間もつないだ形の選び手と合わせた幅を超えず、折り返さない。
 */
export default function CreateRouteButton({ generation, shape }: CreateRouteButtonProps) {
  const t = useTranslations();
  const disabled = generation.blocked !== null && !generation.running;
  const variant = disabled ? "secondary" : "primary";
  const dirty = conditionsDirtyMark(generation.conditionsDirty, t("route.generate.name"));
  const joined = shape !== undefined && !generation.running;
  return (
    <div className="flex min-w-0 flex-1 items-center justify-end">
      {joined && shape(variant)}
      <Button
        variant={variant}
        size="lg"
        className={cn(dirty.className, "min-w-0 whitespace-nowrap font-bold", joined && "rounded-l-none")}
        disabled={disabled}
        onClick={() => void generation.submit()}
        aria-label={generation.progressLabel ?? dirty["aria-label"]}
        usage={t("route.generate.usage", {
          dirty: String(generation.conditionsDirty),
          dirtyText: CONDITIONS_DIRTY_TEXT,
          road: MAP_OVERLAY_GROUP_LABELS.road,
          outcome: t("route.outcome.list"),
        })}
      >
        {dirty.dot}
        {generation.running && <Spinner size={18} />}
        {generation.progressShortLabel ?? t("route.generate.name")}
      </Button>
      {generation.running && (
        <CloseButton
          className="ml-1"
          onClick={generation.cancel}
          aria-label={t("route.generation.cancel")}
          usage={t("route.generation.cancelUsage")}
        />
      )}
    </div>
  );
}
