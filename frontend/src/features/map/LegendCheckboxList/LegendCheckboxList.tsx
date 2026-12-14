"use client";

import { useTranslations } from "next-intl";
import type { CSSProperties, ReactNode } from "react";

import { List } from "@/components/ui/List/List";
import { Checkbox } from "@/components/ui/Checkbox/Checkbox";
import { ZoomToShowButton } from "@/features/map/ZoomToShowButton/ZoomToShowButton";
import { hiddenAfterToggleAll } from "@/features/map/view/legendFilters";
import { cn } from "@/lib/cn";
import { groupRuns } from "@/lib/groupRuns";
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
  /** 今の拡大率では地図に描かない間だけ渡す。どのチェックも、押すとこれで地図を拡大する拡大の印にする。 */
  onZoomToShow?: () => void;
}

/** 色見本の見た目。大きさで意味を示す行だけ、色見本の大きさを地図の点へ合わせる。 */
function legendSwatchStyle(entry: LegendEntry): CSSProperties {
  const background = legendSwatchBackground(entry);
  if (entry.diameterPx === undefined) return { background };
  return { background, width: entry.diameterPx, height: entry.diameterPx };
}

/** 凡例をチェックボックスの縦の一覧として描く。行の中身はチェックボックス+見本+ラベルと、行の説明の（i）（`LegendRow`）。
 * 小見出し（`LegendEntry.group`）を持つ行は、続く同じ小見出しの下にまとめる。隠せない行（`LegendEntry.fixed`）はチェックを出さず、
 * 同じ幅を空けて見本の位置を揃える。
 * ラベルは言葉の切れ目で折り、切れ目の無い長い語だけ語の中で折る（狭い凡例の箱から横にはみ出さない）。添え（`note`）は
 * 縮めず同じ行の右に置く。 */
export default function LegendCheckboxList({
  legend,
  hiddenKeys,
  onToggle,
  onSetHidden,
  heading,
  rowFallbackClassName,
  renderSwatch,
  onZoomToShow,
}: LegendCheckboxListProps) {
  const t = useTranslations("map.legend");
  const headingName = heading || t("heading");
  return (
    <>
      {onSetHidden && (
        <label className="flex cursor-pointer items-center gap-1.5">
          {onZoomToShow ? (
            <ZoomToShowButton target={headingName} onPress={onZoomToShow} />
          ) : (
            <Checkbox
              size="compact"
              checked={hiddenKeys.length === 0}
              onCheckedChange={() => onSetHidden(hiddenAfterToggleAll(legend, hiddenKeys))}
              aria-label={heading ? t("toggleAllOf", { heading }) : t("toggleAll")}
            />
          )}
          <span className="text-caption font-bold text-muted">{headingName}</span>
        </label>
      )}
      {groupRuns(legend, (entry) => entry.group).map((run, index) => (
        <section key={`${index}:${run.group}`} className={cn(index > 0 && "pt-1")}>
          {run.group !== null && <h5 className="text-caption font-bold text-muted">{run.group}</h5>}
          <List>
            {run.items.map((entry) => (
              <li key={entry.key} className={entry.isFallback ? rowFallbackClassName : undefined}>
                <LegendRow entry={entry}>
                  <label className="text-caption flex items-center gap-1.5 break-words">
                    {entry.fixed ? (
                      <span aria-hidden="true" className="size-7 flex-none" />
                    ) : onZoomToShow ? (
                      <ZoomToShowButton target={entry.label} onPress={onZoomToShow} />
                    ) : (
                      <Checkbox
                        size="compact"
                        checked={!hiddenKeys.includes(entry.key)}
                        onCheckedChange={() => onToggle(entry.key)}
                        aria-label={entry.label}
                      />
                    )}
                    {renderSwatch ? (
                      renderSwatch(entry)
                    ) : (
                      <span
                        aria-hidden="true"
                        className={cn(LEGEND_SWATCH_RING_CLASS, "inline-block h-1.5 w-2.5 flex-shrink-0 rounded-sm")}
                        style={legendSwatchStyle(entry)}
                      />
                    )}
                    {entry.note === undefined ? (
                      entry.label
                    ) : (
                      <>
                        <span className="min-w-0 flex-1">{entry.label}</span>
                        <span className="text-caption flex-none text-muted">{entry.note}</span>
                      </>
                    )}
                  </label>
                </LegendRow>
              </li>
            ))}
          </List>
        </section>
      ))}
    </>
  );
}
