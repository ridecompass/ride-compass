"use client";

import { useTranslations } from "next-intl";

import { Button, CloseButton } from "@/components/ui/Button/Button";
import { Spinner } from "@/components/ui/Spinner/Spinner";
import type { useRouteGeneration } from "@/features/route/useRouteGeneration";

type More = NonNullable<ReturnType<typeof useRouteGeneration>["more"]>;

interface MoreRoutesButtonProps {
  more: More;
  /** ルートを生成している間か（押し直した生成が並ぶ候補を入れ替えるので、その間は押せない）。 */
  generating: boolean;
}

/**
 * 候補の列の右端の「＋ 追加」。探している間は同じ場所が経過秒とキャンセルの ✕ になり、これ以上の候補が無ければ押せない形に戻る。
 * 高さは列の高さに合わせ、板を高くしない。
 */
export function MoreRoutesButton({ more, generating }: MoreRoutesButtonProps) {
  const t = useTranslations("route.generation");
  return (
    <div className="flex flex-none items-stretch pt-2.5">
      {more.state === "running" ? (
        <div className="flex items-center gap-0.5 text-caption">
          <span role="timer" aria-label={more.elapsedLabel} className="flex items-center gap-1 tabular-nums">
            <Spinner size={14} />
            {more.elapsedLabel}
          </span>
          <CloseButton onClick={more.cancel} aria-label={t("cancel")} usage={t("moreCancelUsage")} />
        </div>
      ) : (
        <Button
          variant="text"
          size="sm"
          className="h-full"
          disabled={more.state === "exhausted" || generating}
          onClick={more.search}
          usage={t("moreUsage")}
        >
          {t("more")}
        </Button>
      )}
    </div>
  );
}
