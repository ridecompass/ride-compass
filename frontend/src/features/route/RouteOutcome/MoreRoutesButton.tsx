"use client";

import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/Button/Button";
import { AddMark, CloseMark } from "@/components/ui/icons/marks";
import { Spinner } from "@/components/ui/Spinner/Spinner";
import type { useRouteGeneration } from "@/features/route/useRouteGeneration";

type More = NonNullable<ReturnType<typeof useRouteGeneration>["more"]>;

interface MoreRoutesButtonProps {
  more: More;
  /** ルートを生成している間か（押し直した生成が並ぶ候補を入れ替えるので、その間は押せない）。 */
  generating: boolean;
}

/**
 * 候補の列の右端の「＋ 追加」の箱。探している間は同じ箱が、上から回る印・経過秒・キャンセルの ✕ になり、これ以上の候補が無ければ押せない形に戻る。
 * 箱の幅はどの状態でも同じで、高さは列のカードに合わせる（板を高くしない）。上の余白は、カードの上の縁にはみ出す名前の分。
 */
export function MoreRoutesButton({ more, generating }: MoreRoutesButtonProps) {
  const t = useTranslations("route.generation");
  const news = useTranslations("route.outcome.news");
  return (
    <div className="flex w-12 flex-none items-stretch pt-2.5">
      {more.state === "running" ? (
        <div className="text-caption flex w-full flex-col items-center justify-center gap-0.5 rounded-sm border border-border text-muted">
          <span
            role="timer"
            aria-label={more.elapsedLabel}
            className="flex flex-col items-center gap-0.5 leading-none tabular-nums"
          >
            <Spinner size={12} />
            {more.elapsedLabel}
          </span>
          <Button
            variant="ghost"
            size="bare"
            // 印は細い線なので、薄い色にせず文字の色で描く。
            className="text-foreground"
            onClick={more.cancel}
            aria-label={t("cancel")}
            usage={t("moreCancelUsage")}
          >
            <CloseMark />
          </Button>
        </div>
      ) : (
        <Button
          variant="secondary"
          size="stacked"
          // 選んだカードと見分けられるよう、アクセントの色を使わず、まだ無いカードの置き場に見える点線の枠にする。
          className="w-full border-dashed bg-transparent"
          disabled={more.state === "exhausted" || generating}
          onClick={more.search}
          usage={t("moreUsage", { renewed: news("renewed"), added: news("added") })}
        >
          <AddMark />
          {t("more")}
        </Button>
      )}
    </div>
  );
}
