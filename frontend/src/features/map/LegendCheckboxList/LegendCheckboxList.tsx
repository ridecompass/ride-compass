"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { List } from "@/components/ui/List/List";
import { Checkbox } from "@/components/ui/Checkbox/Checkbox";
import { ShortLabel } from "@/components/ui/ShortLabel/ShortLabel";
import { ZoomToShowButton } from "@/features/map/ZoomToShowButton/ZoomToShowButton";
import { hiddenAfterToggleAll } from "@/features/map/view/legendFilters";
import { cn } from "@/lib/cn";
import { groupRuns } from "@/lib/groupRuns";
import type { LegendEntry } from "@/lib/mapDisplay/legendFilter";

import LegendRow from "./LegendRow";

interface LegendCheckboxListProps {
  legend: readonly LegendEntry[];
  hiddenKeys: readonly string[];
  onToggle: (key: string) => void;
  /** 先頭の、全段階をまとめて切り替える見出しのチェック（全部表示中なら全部隠し、一部でも隠していれば全部戻す）から呼ぶ。 */
  onSetHidden: (hiddenKeys: string[]) => void;
  /** 見出しの軸の名前。無いのは軸が1本だけで行の名前で足りる凡例で、「凡例」と出す。 */
  heading?: string;
  /** 行の色見本を描く。 */
  renderSwatch: (entry: LegendEntry) => ReactNode;
  /** 今の拡大率では地図に描かない間だけ渡す。どのチェックも、押すとこれで地図を拡大する拡大の印にする。 */
  onZoomToShow?: () => void;
}

/** 「不明・他」等の受け皿（`LegendEntry.isFallback`）の行の見た目。受け皿は他の項目と同列の判定値ではないため、上の行との間の線を破線にして見分ける。 */
export const FALLBACK_ROW_CLASS = "border-dashed";

/** 凡例をチェックボックスの縦の一覧として描く。行の中身はチェックボックス+見本+ラベルと、行の説明の（i）（`LegendRow`）。
 * 小見出し（`LegendEntry.group`）を持つ行は、続く同じ小見出しの下にまとめる。
 * ラベルは言葉の切れ目で折り、切れ目の無い長い語だけ語の中で折る（狭い凡例の箱から横にはみ出さない）。添え（`note`）は
 * 縮めず同じ行の右に置く。 */
export default function LegendCheckboxList({
  legend,
  hiddenKeys,
  onToggle,
  onSetHidden,
  heading,
  renderSwatch,
  onZoomToShow,
}: LegendCheckboxListProps) {
  const t = useTranslations("map.legend");
  const headingName = heading || t("heading");
  return (
    <>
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
      {groupRuns(legend, (entry) => entry.group).map((run, index) => (
        <section key={`${index}:${run.group}`} className={cn(index > 0 && "pt-1")}>
          {run.group !== null && <h5 className="text-caption font-bold text-muted">{run.group}</h5>}
          <List>
            {run.items.map((entry) => (
              <li key={entry.key} className={cn(entry.isFallback && FALLBACK_ROW_CLASS)}>
                <LegendRow entry={entry}>
                  <label className="text-caption flex items-center gap-1.5 break-words">
                    {onZoomToShow ? (
                      <ZoomToShowButton target={entry.label} onPress={onZoomToShow} />
                    ) : (
                      <Checkbox
                        size="compact"
                        checked={!hiddenKeys.includes(entry.key)}
                        onCheckedChange={() => onToggle(entry.key)}
                        aria-label={entry.label}
                      />
                    )}
                    {renderSwatch(entry)}
                    {entry.note === undefined ? (
                      <ShortLabel label={entry.label} short={entry.shortLabel} />
                    ) : (
                      <>
                        <ShortLabel className="min-w-0 flex-1" label={entry.label} short={entry.shortLabel} />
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
