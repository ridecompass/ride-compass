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
  /** ボタンの左に置くもの。空いた幅を使う。 */
  lead?: ReactNode;
  /** ボタンの右につなぐ、作り方の選択（距離）。受けた`variant`で描き、押せない間もボタンと同じ形にそろえる。作っている間は出さない。
   * 中身が自分の置き場を開くなら、この組の上の段に開く。 */
  option?: (variant: "primary" | "secondary") => ReactNode;
  generation: Pick<
    ReturnType<typeof useRouteGeneration>,
    "blocked" | "conditionsDirty" | "running" | "progressLabel" | "submit" | "cancel"
  >;
}

/**
 * 「ルート生成」。今の条件で作れない間は押せなくし、つないだ距離ごと塗りの無い形にする（片方だけ薄い青だと1つのボタンに見えない。
 * 距離は押せないときも選べる）。理由は書かない（見れば分かる）。
 * 条件を変えている本人は設定の側を見ているので、候補を作ったあとに条件を変えたら、押すべきこのボタンの角に印を付けて知らせる。
 * 作っている間は、押した新しい条件で作り直しているので印を出さず、押したことが分かるよう形を回る輪に、文字を進み方に替え、
 * 隣に「キャンセル」を出す（結果は別の所に出るので、押した所で知らせる）。
 */
export default function CreateRouteButton({ generation, lead, option }: CreateRouteButtonProps) {
  const t = useTranslations();
  const disabled = generation.blocked !== null && !generation.running;
  const variant = disabled ? "secondary" : "primary";
  const showDirty = generation.conditionsDirty && !generation.running;
  const joined = option !== undefined && !generation.running;
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end">
      {lead}
      <Button
        variant={variant}
        size="lg"
        className={cn("relative min-w-0 whitespace-nowrap font-bold", joined && "rounded-r-none")}
        disabled={disabled}
        onClick={() => void generation.submit()}
        aria-label={showDirty ? t("route.generate.nameDirty", { dirty: CONDITIONS_DIRTY_TEXT }) : undefined}
        usage={t("route.generate.usage", {
          dirty: String(showDirty),
          dirtyText: CONDITIONS_DIRTY_TEXT,
          road: MAP_OVERLAY_GROUP_LABELS.road,
          outcome: t("route.outcome.list"),
        })}
      >
        {showDirty && <Dot tone="warning" placement="corner" aria-hidden="true" />}
        {generation.running && <Spinner size={18} />}
        {generation.progressLabel ?? t("route.generate.name")}
      </Button>
      {joined && option(variant)}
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
