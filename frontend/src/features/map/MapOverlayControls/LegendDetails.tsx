"use client";

import { useTranslations } from "next-intl";

import { LEGEND_SWATCH_RING_CLASS, legendSwatchBackground, type LegendEntry } from "@/lib/mapDisplay/legendFilter";
import LegendCheckboxList from "@/features/map/LegendCheckboxList/LegendCheckboxList";
import LegendRow from "@/features/map/LegendCheckboxList/LegendRow";
import { cn } from "@/lib/cn";
import { List } from "@/components/ui/List/List";
import { badgeVariants } from "@/components/ui/Badge/Badge";
import { ShortLabel } from "@/components/ui/ShortLabel/ShortLabel";
import { PointIconSwatch } from "@/components/PointIconSwatch/PointIconSwatch";
import {
  hazardBadgeParts,
  WeatherMarkSwatch,
  weatherMarkParts,
} from "@/components/WeatherMarkSwatch/WeatherMarkSwatch";

/** 色見本の点の直径と、線の見本の長さと太さ（px）。点は色が読める大きさにする。 */
const SWATCH_DOT_PX = 12;
const SWATCH_LINE_LENGTH_PX = 20;
const SWATCH_LINE_WIDTH_PX = 7;

/** 一覧の1行ぶんの凡例（1軸ぶん）。 */
export interface LegendFilterSummaryAxis {
  /** 軸の名前（例:「路面の種類」）。 */
  label: string;
  legend: readonly LegendEntry[];
  hiddenKeys: readonly string[];
  /** 非表示キーの保存先の軸id。**これを持つ軸だけが絞り込め**、持たない軸は読み取り専用の凡例になる。 */
  axisId?: string;
}

/** 色見本。パネルへ直に、地図と同じ形（線なら線、点なら点、絵記号の点なら絵記号）で置く——明るい台に載せると、暗いパネルの上では台の
 * 白が色より目立ち、明るい色は台に溶ける。線の行は地図の線より太く、大きさで意味を示す行は地図の点と同じ形の外形を同じ大きさで出す。
 * 見本の枠の幅はそろえ、ラベルの位置を行ごとにずらさない。 */
function renderSwatch(entry: LegendEntry) {
  const markParts =
    entry.badge !== undefined
      ? hazardBadgeParts(entry.badge, entry.color, entry.mark)
      : entry.mark !== undefined
        ? weatherMarkParts(entry.mark, entry.color)
        : null;
  if (markParts !== null) {
    return (
      <span aria-hidden="true" className="inline-flex w-6 flex-shrink-0 items-center justify-center">
        <WeatherMarkSwatch parts={markParts} />
      </span>
    );
  }
  if (entry.glyph !== undefined) {
    return (
      <span aria-hidden="true" className="inline-flex w-6 flex-shrink-0 items-center justify-center">
        <PointIconSwatch color={entry.color} glyph={entry.glyph} sizePx={entry.diameterPx} />
      </span>
    );
  }
  const size = entry.line
    ? { width: SWATCH_LINE_LENGTH_PX, height: SWATCH_LINE_WIDTH_PX }
    : entry.diameterPx !== undefined
      ? { width: entry.diameterPx, height: entry.diameterPx }
      : { width: SWATCH_DOT_PX, height: SWATCH_DOT_PX };
  return (
    <span aria-hidden="true" className="inline-flex w-6 flex-shrink-0 items-center justify-center">
      <span
        className={cn("rounded-full", LEGEND_SWATCH_RING_CLASS)}
        style={{ background: legendSwatchBackground(entry), ...size }}
      />
    </span>
  );
}

// 「不明・他」等の受け皿は他の項目と同列の判定値ではないため、上の行との間の線を破線にして見分ける。
const FALLBACK_ROW_CLASS = "border-dashed";

/** ▾の中の内訳。軸の全カテゴリを並べ、`axisId`を持つ軸はその場で絞り込める。持たない軸は非表示分を薄く見せる。 */
export default function LegendDetails({
  axes,
  onEntryToggle,
  onAxisSetHidden,
  onZoomToShow,
}: {
  axes: readonly LegendFilterSummaryAxis[];
  /** 今の拡大率では地図に描かない間だけ渡す。絞り込みのチェックを、押すとこれで地図を拡大する拡大の印にする。 */
  onZoomToShow?: () => void;
  onEntryToggle: (axisId: string, key: string) => void;
  onAxisSetHidden: (axisId: string, hiddenKeys: string[]) => void;
}) {
  const t = useTranslations("map.legend");
  return (
    <div className="flex flex-col gap-2" data-usage={t("detailsUsage")}>
      {axes.map(({ axisId, ...axis }, axisIndex) => (
        <div key={axisId ?? axisIndex} className="flex flex-col gap-1">
          {axisId ? (
            <LegendCheckboxList
              legend={axis.legend}
              hiddenKeys={axis.hiddenKeys}
              onToggle={(key) => onEntryToggle(axisId, key)}
              onSetHidden={(hiddenKeys) => onAxisSetHidden(axisId, hiddenKeys)}
              heading={axis.label}
              rowFallbackClassName={FALLBACK_ROW_CLASS}
              renderSwatch={renderSwatch}
              onZoomToShow={onZoomToShow}
            />
          ) : (
            <>
              {axis.label && <div className="text-caption font-bold text-muted">{axis.label}</div>}
              <List textRows>
                {axis.legend.map((entry) => {
                  const hidden = axis.hiddenKeys.includes(entry.key);
                  return (
                    <li key={entry.key} className={cn(entry.isFallback && FALLBACK_ROW_CLASS)}>
                      <LegendRow entry={entry}>
                        <div className={cn("text-caption flex items-center gap-1.5", hidden && "opacity-50")}>
                          {renderSwatch(entry)}
                          <ShortLabel className="min-w-0 flex-1" label={entry.label} short={entry.shortLabel} />
                          {hidden && <span className={badgeVariants({ variant: "outline" })}>{t("hidden")}</span>}
                        </div>
                      </LegendRow>
                    </li>
                  );
                })}
              </List>
            </>
          )}
        </div>
      ))}
    </div>
  );
}
