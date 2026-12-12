"use client";

import { useTranslations } from "next-intl";
import { AxisMark } from "@/components/ui/icons/axisIconPalette";
import type { PenaltyRow } from "@/lib/routePenalty";

interface PenaltyBreakdownProps {
  /** 負荷の合計の文。合計を出さない（軸ごとの事実だけを並べる）ならnull。 */
  total: string | null;
  /** 出す軸と、その値の文（区間は分、道は秒か事実。呼ぶ側が値の無い軸を外す）。 */
  items: readonly { row: PenaltyRow; text: string }[];
}

/** 負荷の内訳の1行（区間の小窓と道の小窓）: 合計と、軸ごとの絵（軸の色）・名前・値。絵の意味を知らなくても読めるよう名前を出す。
 * 行は小窓の幅を決めず（上の行が決める）、その幅の中で軸のまとまりごとに折り返す。 */
export default function PenaltyBreakdown({ total, items }: PenaltyBreakdownProps) {
  const t = useTranslations("common.mapPopup");
  if (total === null && items.length === 0) return null;
  return (
    <div
      role="group"
      aria-label={t("burdenBreakdown")}
      className="flex flex-wrap items-center gap-x-2.5 tabular-nums [contain:inline-size]"
    >
      {total !== null && (
        <span className="inline-flex items-center gap-1">
          <span className="text-muted">{t("burden")}</span>
          <span className="font-bold">{total}</span>
        </span>
      )}
      {items.map(({ row, text }) => (
        <span key={row.id} className="inline-flex items-center gap-0.5 whitespace-nowrap text-muted-strong">
          <AxisMark iconId={row.iconId} color={row.color} />
          {row.label}
          <span className="pl-0.5">{text}</span>
        </span>
      ))}
    </div>
  );
}
