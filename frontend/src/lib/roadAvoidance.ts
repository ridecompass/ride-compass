import type { MapTheme } from "@/lib/mapTheme";
import type { RoadAvoidanceOverride, RoadAvoidanceView, RoadMapLayerView } from "@/types/route";

// 道の区分の行ごとの避け方。**行・段・既定と段の色は画面の設定（`road_classes.avoidance`）が配る**。端末に覚えるのは利用者が
// 選んだ段だけで、要求へもそのまま送る——足りない行の既定の段はbackendが今の行へ揃える（画面の設定が届く前に送っても、選んだ段が
// 落ちない）。

export type AvoidanceLevel = RoadAvoidanceOverride[string];
export type AvoidanceRow = RoadAvoidanceView["rows"][number];
export type AvoidanceLevelView = RoadAvoidanceView["levels"][number];

/** 標準（どの行も既定の段）。選んだ段だけを書くので、空で表す。 */
export const STANDARD_ROAD_AVOIDANCE: RoadAvoidanceOverride = {};

/** 道路タブの「地図に表示」（道路タブを出している間、段を地図の道に塗るか。端末に覚える）と、今の拡大率では塗れない理由
 * （無ければnull。ある間は「地図に表示」を拡大の印にして押せなくする）。地図の見え方が持ち、道路タブへ渡す。 */
export interface RoadTabMap {
  on: boolean;
  onChange: (on: boolean) => void;
  notice: string | null;
  /** 道の線を塗れる拡大率まで地図を拡大する（中心は動かさない）。 */
  onZoomToMap: () => void;
}

/** 段が地図に塗る色を持つか。持たない段は何も指定していない扱い。 */
export function isPainted(level: AvoidanceLevelView): level is AvoidanceLevelView & { color: string } {
  return level.color !== null;
}

/** 画面に出す行の段。選べない行と、選んでいない行は既定の段。 */
export function avoidanceLevelOf(row: AvoidanceRow, chosen: RoadAvoidanceOverride): AvoidanceLevel {
  return (row.selectable ? chosen[row.key] : undefined) ?? row.default;
}

/** 地図に塗る段（並びは画面の設定の`levels`の並びで、1つの道がいくつもの行に当たれば後ろの段が効く。`color`は地の明るさに
 * 合わせた色）と、段ごとにその段にした行（タイルのプロパティ`section`の値`classKey`）。塗るのは利用者が選べる行だけ——選べない行
 * （いつも通れない道）は利用者が決めた禁止ではない。 */
export interface AvoidanceChoice {
  readonly levels: readonly { readonly key: AvoidanceLevel; readonly color: string }[];
  readonly rows: readonly { readonly section: string; readonly classKey: string; readonly level: AvoidanceLevel }[];
}

export function avoidanceChoiceOf(
  avoidance: RoadAvoidanceView,
  chosen: RoadAvoidanceOverride,
  theme: MapTheme,
): AvoidanceChoice {
  const levels = avoidance.levels
    .filter(isPainted)
    .map((level) => ({ key: level.key, color: theme === "dark" ? (level.color_on_dark ?? level.color) : level.color }));
  const painted = new Set(levels.map(({ key }) => key));
  const rows = avoidance.rows.flatMap((row) => {
    if (!row.selectable) return [];
    const level = avoidanceLevelOf(row, chosen);
    return painted.has(level) ? [{ section: row.section, classKey: row.class_key, level }] : [];
  });
  return { levels, rows };
}

/** 道の線の層`layer`の区分の鍵を、今の段で強い順（`AvoidanceChoice.levels`の後ろの段ほど強い）に並べたもの（同じ強さなら層の区分の
 * 並び＝管理データの並び。塗る段の行の無い区分は一番弱い）。区間が層の2つ以上の区分に当たれば、先の区分の色・凡例の行で描く。 */
export function classKeysByStrength(choice: AvoidanceChoice, layer: RoadMapLayerView): readonly string[] {
  const strength = new Map<string, number>();
  for (const row of choice.rows) {
    if (row.section !== layer.id) continue;
    const rank = choice.levels.findIndex(({ key }) => key === row.level);
    strength.set(row.classKey, Math.max(rank, strength.get(row.classKey) ?? -1));
  }
  return layer.classes.map(({ key }) => key).sort((a, b) => (strength.get(b) ?? -1) - (strength.get(a) ?? -1));
}
