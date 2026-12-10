"use client";

import { useTranslations } from "next-intl";
import { translate } from "@/i18n/config";
import { useId, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/Button/Button";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import { InfoIcon } from "@/components/ui/icons/lucideIcons";
import { cn } from "@/lib/cn";
import type { LegendEntry } from "@/lib/mapDisplay/legendFilter";

/** 行の右端の（i）（`toggle`）と、押すと行のすぐ下に開く`label`の説明（`text`）。説明が無ければどちらも出さない。
 * `indented`は、説明をチェックの幅だけ字下げして行の名前にそろえるか（チェックの無い行では偽）。 */
export function useRowDescription(label: string, description: string | undefined, usage: string, indented = true) {
  const t = useTranslations("map.legend");
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!description) return { open: false, toggle: null, text: null };
  return {
    open,
    toggle: (
      <Button
        variant="info"
        size="bare"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={t("descriptionToggle", { label, open: String(open) })}
        onClick={() => setOpen((current) => !current)}
        usage={usage}
      >
        <InfoIcon />
      </Button>
    ),
    text: open && (
      <p id={id} className={cn("text-caption", "mb-1 whitespace-normal", "text-neutral", indented && "pl-6")}>
        <GuideText text={description} />
      </p>
    ),
  };
}

/** 行の右端の▾（`toggle`）と、押すと行のすぐ下に開く`label`の説明（`description`）と凡例（`panel`）の置き場（`region`）。
 * どちらも無ければ▾を出さない。説明は凡例の上に置き、行の名前にそろえて字下げする。 */
export function useRowDetails(label: string, description: string | undefined, panel: ReactNode) {
  const t = useTranslations("map.legend");
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!description && !panel) return { toggle: null, region: null };
  return {
    toggle: (
      <Button
        variant="ghost"
        size="iconSm"
        className="group"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={t("rowDetails", { label })}
        onClick={() => setOpen((current) => !current)}
        usage={t("rowDetailsUsage")}
      >
        <span
          aria-hidden="true"
          className={cn(
            "text-caption",
            "inline-block transition-transform duration-150 group-aria-expanded:rotate-180",
            "leading-none",
          )}
        >
          {translate("common.marks.disclosure")}
        </span>
      </Button>
    ),
    region: open && (
      <div
        id={id}
        role="region"
        aria-label={t("rowDetails", { label })}
        className={cn("mt-0.5 mb-1.5 ml-9 pl-2", "border-l-2 border-border")}
      >
        {description && (
          <p className={cn("text-caption", "mb-1.5 whitespace-normal", "text-neutral")}>
            <GuideText text={description} />
          </p>
        )}
        {panel}
      </div>
    ),
  };
}

/** 凡例の1行と、行の右端の（i）から行のすぐ下に開く説明（`LegendEntry.description`）。浮きパネルにしないのは、凡例そのものが
 * 行の▾で開く置き場の中にあり、重ねると外を押したときにどちらが閉じるかが読めなくなるため。（i）は行の中身（`children`）の外に
 * 置く——チェックボックスの`label`の中に置くと、押したときに絞り込みまで切り替わる。 */
export default function LegendRow({
  entry,
  className,
  children,
}: {
  entry: LegendEntry;
  className?: string;
  children: ReactNode;
}) {
  const t = useTranslations("map.legend");
  const description = useRowDescription(entry.label, entry.description, t("entryInfoUsage"));
  if (!description.toggle) return <div className={className}>{children}</div>;
  return (
    <div className={cn("flex flex-col", description.open && "basis-full", className)}>
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">{children}</div>
        {description.toggle}
      </div>
      {description.text}
    </div>
  );
}
