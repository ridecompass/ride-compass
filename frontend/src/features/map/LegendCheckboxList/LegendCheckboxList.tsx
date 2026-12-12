"use client";

import { useTranslations } from "next-intl";
import type { CSSProperties, ReactNode } from "react";

import { List } from "@/components/ui/List/List";
import { Checkbox } from "@/components/ui/Checkbox/Checkbox";
import { hiddenAfterToggleAll } from "@/features/map/view/legendFilters";
import { cn } from "@/lib/cn";
import { LEGEND_SWATCH_RING_CLASS, legendSwatchBackground, type LegendEntry } from "@/lib/mapDisplay/legendFilter";

import LegendRow from "./LegendRow";

interface LegendCheckboxListProps {
  legend: readonly LegendEntry[];
  hiddenKeys: readonly string[];
  onToggle: (key: string) => void;
  /** 渡すと、先頭に全段階をまとめて切り替える見出しのチェックを出す（全部表示中なら全部隠し、一部でも隠していれば全部戻す）。 */
  onSetHidden?: (hiddenKeys: string[]) => void;
  /** 見出しの軸の名前。無いのは軸が1本だけで行の名前で足りる凡例で、「凡例」と出す。 */
  heading?: string;
  /** 「不明・他」等の受け皿カテゴリ（LegendEntry.isFallback）専用の追加class。
   * 未指定の呼び出し元はisFallbackを特別扱いしない。 */
  rowFallbackClassName?: string;
  /** 見本を呼び出し側が描く（既定は色の帯）。 */
  renderSwatch?: (entry: LegendEntry) => ReactNode;
  /** 今は地図に描かない理由。渡すと、どのチェックも横棒にして押せなくし、理由を読み上げの説明に渡す。 */
  unavailableReason?: string | null;
}

/** 色見本の見た目。大きさで意味を示す行だけ、色見本の大きさを地図の点へ合わせる。 */
function legendSwatchStyle(entry: LegendEntry): CSSProperties {
  const background = legendSwatchBackground(entry);
  if (entry.diameterPx === undefined) return { background };
  return { background, width: entry.diameterPx, height: entry.diameterPx };
}

/** 凡例をチェックボックスの縦の一覧として描く。行の中身はチェックボックス+見本+ラベルと、行の説明の（i）（`LegendRow`）。
 * ラベルは句が行より長いときだけ句の中でも折る（狭い凡例の箱から横にはみ出さない）。 */
export default function LegendCheckboxList({
  legend,
  hiddenKeys,
  onToggle,
  onSetHidden,
  heading,
  rowFallbackClassName,
  renderSwatch,
  unavailableReason,
}: LegendCheckboxListProps) {
  const t = useTranslations("map.legend");
  const unavailable = {
    disabled: Boolean(unavailableReason),
    "aria-description": unavailableReason ?? undefined,
  };
  return (
    <>
      {onSetHidden && (
        <label className={cn("flex items-center gap-1.5", !unavailableReason && "cursor-pointer")}>
          <Checkbox
            {...unavailable}
            checked={unavailableReason ? "indeterminate" : hiddenKeys.length === 0}
            onCheckedChange={() => onSetHidden(hiddenAfterToggleAll(legend, hiddenKeys))}
            aria-label={heading ? t("toggleAllOf", { heading }) : t("toggleAll")}
          />
          <span className="text-caption font-bold text-muted">{heading || t("heading")}</span>
        </label>
      )}
      <List textRows>
        {legend.map((entry) => (
          <li key={entry.key} className={entry.isFallback ? rowFallbackClassName : undefined}>
            <LegendRow entry={entry}>
              <label className="text-body flex items-center gap-1.5 wrap-anywhere">
                <Checkbox
                  {...unavailable}
                  checked={unavailableReason ? "indeterminate" : !hiddenKeys.includes(entry.key)}
                  onCheckedChange={() => onToggle(entry.key)}
                  aria-label={entry.label}
                />
                {renderSwatch ? (
                  renderSwatch(entry)
                ) : (
                  <span
                    aria-hidden="true"
                    className={cn(LEGEND_SWATCH_RING_CLASS, "inline-block h-1.5 w-2.5 flex-shrink-0 rounded-sm")}
                    style={legendSwatchStyle(entry)}
                  />
                )}
                {entry.label}
              </label>
            </LegendRow>
          </li>
        ))}
      </List>
    </>
  );
}
