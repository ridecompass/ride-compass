import type { MapTheme } from "@/lib/mapTheme";
import type { RoadAvoidanceOverride, RoadAvoidanceView } from "@/types/route";

// 道の区分の行ごとの避け方。**行・段・既定と段の色は画面の設定（`road_classes.avoidance`）が配る**。端末に覚えるのは利用者が
// 選んだ段だけで、要求へもそのまま送る——足りない行の既定の段はbackendが今の行へ揃える（画面の設定が届く前に送っても、選んだ段が
// 落ちない）。

export type AvoidanceLevel = RoadAvoidanceOverride[string];
export type AvoidanceRow = RoadAvoidanceView["rows"][number];
export type AvoidanceLevelView = RoadAvoidanceView["levels"][number];

/** 標準（どの行も既定の段）。選んだ段だけを書くので、空で表す。 */
export const STANDARD_ROAD_AVOIDANCE: RoadAvoidanceOverride = {};

/** 段が地図に塗る色を持つか。持たない段は何も指定していない扱い。 */
export function isPainted(level: AvoidanceLevelView): level is AvoidanceLevelView & { color: string } {
  return level.color !== null;
}

/** 段を地図に塗る色（地の明るさに合わせる）。 */
export function paintColorOf(level: AvoidanceLevelView & { color: string }, theme: MapTheme): string {
  return theme === "dark" ? (level.color_on_dark ?? level.color) : level.color;
}

/** 段が道を避ける側か。段は倍率の小さい順に並ぶので、塗らない段（何も指定していない段）より後ろの段が避ける側。 */
export function avoidsRoad(levels: readonly AvoidanceLevelView[], level: AvoidanceLevel): boolean {
  const neutral = levels.findIndex((candidate) => !isPainted(candidate));
  return neutral >= 0 && levels.findIndex((candidate) => candidate.key === level) > neutral;
}

/** 行を見出しごとにまとめる（並びは見出しの並び、その中は行の並び。行の無い見出しは出さない）。道路タブと地図の「避ける道」の
 * タブが同じ並びで出す。 */
export function avoidanceSections(avoidance: RoadAvoidanceView) {
  return avoidance.sections
    .map((section) => ({ ...section, rows: avoidance.rows.filter((row) => row.heading === section.key) }))
    .filter(({ rows }) => rows.length > 0);
}

/** 画面に出す行の段。選べない行と、選んでいない行は既定の段。 */
export function avoidanceLevelOf(row: AvoidanceRow, chosen: RoadAvoidanceOverride): AvoidanceLevel {
  return (row.selectable ? chosen[row.key] : undefined) ?? row.default;
}

/** 行を地図に塗れるか。利用者が選べる行で、段が色を持つもの——選べない行（いつも通れない道）は利用者が決めた禁止ではない。 */
export function paintsRow(row: AvoidanceRow, level: AvoidanceLevelView): level is AvoidanceLevelView & { color: string } {
  return row.selectable && isPainted(level);
}

/** 地図に塗る段（並びは画面の設定の`levels`の並びで、1つの道がいくつもの行に当たれば後ろの段が効く。`color`は地の明るさに
 * 合わせた色）と、段ごとにその段にした行（タイルのプロパティ`section`の値`classKey`）。塗るのは、塗れる行（`paintsRow`）のうち
 * 地図に塗ると選んだ行（`shownRows`の鍵）だけ。 */
export interface AvoidanceChoice {
  readonly levels: readonly { readonly key: AvoidanceLevel; readonly color: string }[];
  readonly rows: readonly { readonly section: string; readonly classKey: string; readonly level: AvoidanceLevel }[];
}

export function avoidanceChoiceOf(
  avoidance: RoadAvoidanceView,
  chosen: RoadAvoidanceOverride,
  theme: MapTheme,
  shownRows: readonly string[],
): AvoidanceChoice {
  const levels = avoidance.levels
    .filter(isPainted)
    .map((level) => ({ key: level.key, color: paintColorOf(level, theme) }));
  const rows = avoidance.rows.flatMap((row) => {
    const level = avoidance.levels.find(({ key }) => key === avoidanceLevelOf(row, chosen));
    return level && paintsRow(row, level) && shownRows.includes(row.key)
      ? [{ section: row.section, classKey: row.class_key, level: level.key }]
      : [];
  });
  return { levels, rows };
}
