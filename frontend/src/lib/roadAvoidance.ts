import type { LegendEntry } from "@/lib/mapDisplay/legendFilter";
import { semanticColorsOn, type MapTheme } from "@/lib/mapTheme";
import type { RoadAvoidanceOverride, RoadAvoidanceView, RoadMapLayerView } from "@/types/route";

// 道の区分の行ごとの避け方。**行・段・既定と段の色は画面の設定（`road_classes.avoidance`）が配る**。端末に覚えるのは利用者が
// 選んだ段だけで、要求へもそのまま送る——足りない行の既定の段はbackendが今の行へ揃える（画面の設定が届く前に送っても、選んだ段が
// 落ちない）。

export type AvoidanceLevel = RoadAvoidanceOverride[string];
export type AvoidanceRow = RoadAvoidanceView["rows"][number];
type AvoidanceLevelView = RoadAvoidanceView["levels"][number];

/** 標準（どの行も既定の段）。選んだ段だけを書くので、空で表す。 */
export const STANDARD_ROAD_AVOIDANCE: RoadAvoidanceOverride = {};

/** 段を地図に塗る色（地の明るさに合わせる）。色を持たない段（何も指定していない）は、色の付く段より沈む灰。 */
function paintColorOf(level: AvoidanceLevelView, theme: MapTheme): string {
  return (
    (theme === "dark" ? (level.color_on_dark ?? level.color) : level.color) ??
    semanticColorsOn(theme).road_avoidance_unset
  );
}

/** 段の名前と、地図に塗る色。 */
export interface LevelPaint {
  readonly name: string;
  readonly color: string;
}

/** 段`key`の名前と塗る色。配られていない段（画面の設定が届く前・端末に残った消えた段）は無い。 */
export function levelPaintOf(
  avoidance: RoadAvoidanceView,
  key: AvoidanceLevel,
  theme: MapTheme,
): LevelPaint | undefined {
  const level = avoidance.levels.find((candidate) => candidate.key === key);
  return level && { name: level.name, color: paintColorOf(level, theme) };
}

/** 行を見出しごとにまとめる（並びは見出しの並び、その中は行の並び。行の無い見出しは出さない）。 */
export function avoidanceSections(avoidance: RoadAvoidanceView) {
  return avoidance.sections
    .map((section) => ({ ...section, rows: avoidance.rows.filter((row) => row.heading === section.key) }))
    .filter(({ rows }) => rows.length > 0);
}

/** 画面に出す行の段。選べない行と、選んでいない行は既定の段。 */
export function avoidanceLevelOf(row: AvoidanceRow, chosen: RoadAvoidanceOverride): AvoidanceLevel {
  return (row.selectable ? chosen[row.key] : undefined) ?? row.default;
}

/** 地図に塗る避け方（強い順。1つの道がいくつもの行に当たれば先の避け方が効く。`color`は地の明るさに合わせた色）と、避け方ごとに
 * その避け方にした行（タイルのプロパティ`section`の値`classKey`）。行は選べない行（いつも通れない道）も含む全部で、2つ以上の区分に
 * 当たる道の強さ（`classKeysByStrength`）はどの行も数え、避け方の色で塗るのは`shown`の行だけ。 */
export interface AvoidanceChoice {
  /** `designated`は段が色を持つか（持たない段は何も指定していない扱い）。 */
  readonly levels: readonly { readonly key: AvoidanceLevel; readonly color: string; readonly designated: boolean }[];
  readonly rows: readonly {
    readonly section: string;
    readonly classKey: string;
    readonly level: AvoidanceLevel;
    readonly shown: boolean;
  }[];
}

export function avoidanceChoiceOf(
  avoidance: RoadAvoidanceView,
  chosen: RoadAvoidanceOverride,
  theme: MapTheme,
  isShown: (row: AvoidanceRow) => boolean = () => false,
): AvoidanceChoice {
  const levels = [...avoidance.levels]
    .sort((a, b) => b.strength - a.strength)
    .map((level) => ({ key: level.key, color: paintColorOf(level, theme), designated: level.color !== null }));
  // 配られていない段の行（端末に残った消えた段）は塗らない。
  const rows = avoidance.rows.flatMap((row) => {
    const level = avoidanceLevelOf(row, chosen);
    return levels.some(({ key }) => key === level)
      ? [{ section: row.section, classKey: row.class_key, level, shown: isShown(row) }]
      : [];
  });
  return { levels, rows };
}

/** 道の線の層`layer`の区分の鍵を、今の段で強い順（`AvoidanceChoice.levels`の先の段ほど強い）に並べたもの（同じ強さなら層の区分の
 * 並び＝管理データの並び。何も指定していない段の行と行の無い区分は一番弱い）。区間が層の2つ以上の区分に当たれば、先の区分の色・凡例の
 * 行で描く。 */
export function classKeysByStrength(choice: AvoidanceChoice, layer: RoadMapLayerView): readonly string[] {
  // 区分ごとの、当たる行の段のうち一番強い段の`choice.levels`での位置（小さいほど強い。行の無い区分は段の数）。
  const weakest = choice.levels.length;
  const rank = new Map<string, number>();
  for (const row of choice.rows) {
    if (row.section !== layer.id) continue;
    const index = choice.levels.findIndex(({ key, designated }) => key === row.level && designated);
    if (index < 0) continue;
    rank.set(row.classKey, Math.min(index, rank.get(row.classKey) ?? weakest));
  }
  return layer.classes.map(({ key }) => key).sort((a, b) => (rank.get(a) ?? weakest) - (rank.get(b) ?? weakest));
}

/** 道の線の層の区分ごとの、今の避け方の名前と、地図に塗る色。 */
export type ClassAvoidance = ReadonlyMap<string, LevelPaint>;

/** 道の線の層（`layerIds`）に無い行（見出しが層でない行。いつも通れない道）の、避け方ごとの凡例の行。小見出しは行の見出しの名前で、
 * 見本と添えは行の段の色と名前。道路タブで選べない行と同じく、凡例でも隠せない。配られていない段の行は出さない。 */
export function unlayeredAvoidanceEntries(
  avoidance: RoadAvoidanceView,
  chosen: RoadAvoidanceOverride,
  theme: MapTheme,
  layerIds: ReadonlySet<string>,
): readonly LegendEntry[] {
  const headings = new Map(avoidance.sections.map((section) => [section.key, section.label]));
  return avoidance.rows.flatMap((row) => {
    const paint = layerIds.has(row.heading) ? undefined : levelPaintOf(avoidance, avoidanceLevelOf(row, chosen), theme);
    return paint === undefined
      ? []
      : [
          {
            key: row.key,
            label: row.label,
            description: row.description,
            color: paint.color,
            note: paint.name,
            line: true as const,
            group: headings.get(row.heading) ?? null,
            fixed: true as const,
          },
        ];
  });
}

/** 道の線の層`layerId`の区分ごとの避け方。避け方の行の無い区分は持たない。 */
export function classAvoidanceOf(
  avoidance: RoadAvoidanceView,
  chosen: RoadAvoidanceOverride,
  theme: MapTheme,
  layerId: string,
): ClassAvoidance {
  return new Map(
    avoidance.rows.flatMap((row) => {
      const paint = row.section === layerId ? levelPaintOf(avoidance, avoidanceLevelOf(row, chosen), theme) : undefined;
      return paint === undefined ? [] : [[row.class_key, paint] as const];
    }),
  );
}
