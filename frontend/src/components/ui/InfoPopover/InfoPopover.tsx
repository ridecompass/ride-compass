"use client";

import { useTranslations } from "next-intl";
import { useContext, useId, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { InfoIcon } from "@/components/ui/icons/lucideIcons";
import { Button } from "@/components/ui/Button/Button";
import { calloutVariants } from "@/components/ui/Callout/Callout";
import { InsideFloating } from "@/components/ui/windowLayers";
import { cn } from "@/lib/cn";

interface InfoPopoverProps {
  /** 置き場に合わせた余白・大きさ（見た目の土台は(i)のボタン）。 */
  triggerClassName?: string;
  /** (i)ボタンのアクセシブル名の**主語**（例:「欠損割合の見方」）。開閉状態に応じて
   * 「◯◯を表示」「◯◯を隠す」を組み立てるため、呼び出し側は動詞を含めない。 */
  triggerAriaLabel: string;
  /** 指定するとトリガーの手前に見出し文言を描画し、見出しとトリガーを1つの要素で囲む
   * （フォーム項目のラベル脇に(i)を置く形）。省略時はトリガー単体。 */
  label?: ReactNode;
  labelClassName?: string;
  /** トリガーボタンの中身。省略時は(i)アイコン。凡例チップのように、見出しそのものを
   * 押させたい呼び出し側が差し替える（アクセシブル名は`triggerAriaLabel`が担うため
   * 中身を変えても読み上げは変わらない）。 */
  triggerContent?: ReactNode;
  children: ReactNode;
}

/** 見出し脇の(i)を押すと、言葉・数値の意味を短い説明で開く。浮く窓（吹き出し・地図の小窓）の中では吹き出しを重ねず、
 * 窓の中身の後ろの置き場に説明を展開する。 */
export default function InfoPopover({
  triggerClassName,
  triggerAriaLabel,
  label,
  labelClassName,
  triggerContent,
  children,
}: InfoPopoverProps) {
  const t = useTranslations("common");
  const [open, setOpen] = useState(false);
  const inside = useContext(InsideFloating);
  const noteId = useId();
  const button = (props: Partial<React.ComponentProps<typeof Button>>) => (
    <Button
      variant="info"
      size="bare"
      className={triggerClassName}
      aria-label={t(open ? "info.hide" : "info.show", { name: triggerAriaLabel })}
      usage={t("info.usage")}
      {...props}
    >
      {triggerContent ?? <InfoIcon />}
    </Button>
  );
  const labelled = (trigger: ReactNode) =>
    label === undefined ? (
      trigger
    ) : (
      <span className={labelClassName}>
        {label}
        {trigger}
      </span>
    );

  if (inside !== null) {
    return (
      <>
        {labelled(
          button({
            "aria-expanded": open,
            "aria-controls": open ? noteId : undefined,
            onClick: () => setOpen((current) => !current),
          }),
        )}
        {open &&
          inside.notes !== null &&
          // 説明は窓の今の幅で折り返し、窓の幅を押し広げない（幅0から窓の幅いっぱいへ伸ばす）。
          createPortal(
            <p
              id={noteId}
              className={cn(calloutVariants({ tone: "info" }), "mt-1 w-0 min-w-full whitespace-normal")}
            >
              {children}
            </p>,
            inside.notes,
          )}
      </>
    );
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      {labelled(<PopoverTrigger asChild>{button({})}</PopoverTrigger>)}
      <PopoverContent tone="notice" className="max-w-64" side="bottom" align="start">
        {children}
      </PopoverContent>
    </Popover>
  );
}
