/** 道路の色を避け方ごとにしている間の、避け方の段ごとのチェック。段のチェックは、出している道の線の層の凡例の行のうち、
 * 今その段にしている行のチェックをまとめて読み書きする（段ごとに別の値を覚えない）。 */
import { avoidanceLevelOf, levelPaintOf, type AvoidanceLevel } from "@/lib/roadAvoidance";
import type { MapTheme } from "@/lib/mapTheme";
import type { RoadAvoidanceOverride, RoadAvoidanceView } from "@/types/route";

import { hiddenKeysOf, withHiddenKeys } from "./legendFilters";
import type { HiddenLegendKeys } from "./mapLook";

/** 行が全部出ている（真）・全部隠れている（偽）・一部だけ出ている（`indeterminate`）。 */
export type LevelCheckState = boolean | "indeterminate";

/** 段1つのチェック。`checked`が null の段は、出している層にその段の行が無い。 */
export interface LevelCheck {
  readonly key: AvoidanceLevel;
  readonly name: string;
  readonly color: string;
  readonly checked: LevelCheckState | null;
}

interface LegendRowKey {
  readonly layer: string;
  readonly classKey: string;
}

/** 出している道の線の層`layerIds`にある避け方の行の、凡例の行の鍵（層と区分）。`level`を渡せば、今その段の行だけ。 */
function rowKeysOf(
  avoidance: RoadAvoidanceView,
  chosen: RoadAvoidanceOverride,
  layerIds: readonly string[],
  level?: AvoidanceLevel,
): LegendRowKey[] {
  return avoidance.rows
    .filter((row) => layerIds.includes(row.heading) && (level === undefined || avoidanceLevelOf(row, chosen) === level))
    .map((row) => ({ layer: row.heading, classKey: row.class_key }));
}

function stateOf(rows: readonly LegendRowKey[], hidden: HiddenLegendKeys): LevelCheckState | null {
  if (rows.length === 0) return null;
  const shown = rows.filter(({ layer, classKey }) => !hiddenKeysOf(hidden, layer).includes(classKey)).length;
  return shown === rows.length ? true : shown === 0 ? false : "indeterminate";
}

/** 段ごとのチェック（並びは道路タブの段の並び）と、全部の段のチェック。 */
export function levelChecksOf(
  avoidance: RoadAvoidanceView,
  chosen: RoadAvoidanceOverride,
  theme: MapTheme,
  layerIds: readonly string[],
  hidden: HiddenLegendKeys,
): { readonly levels: readonly LevelCheck[]; readonly all: LevelCheckState | null } {
  const levels = avoidance.levels.flatMap(({ key }) => {
    const paint = levelPaintOf(avoidance, key, theme);
    return paint ? [{ key, ...paint, checked: stateOf(rowKeysOf(avoidance, chosen, layerIds, key), hidden) }] : [];
  });
  return { levels, all: stateOf(rowKeysOf(avoidance, chosen, layerIds), hidden) };
}

/** 段`level`（null は全部の段）の行のチェックを`on`にしたあとの、凡例で隠す行。ほかの行の隠し方は変えない。 */
export function hiddenAfterLevelCheck(
  avoidance: RoadAvoidanceView,
  chosen: RoadAvoidanceOverride,
  layerIds: readonly string[],
  hidden: HiddenLegendKeys,
  level: AvoidanceLevel | null,
  on: boolean,
): HiddenLegendKeys {
  const rows = rowKeysOf(avoidance, chosen, layerIds, level ?? undefined);
  return [...new Set(rows.map(({ layer }) => layer))].reduce((store, layer) => {
    const keys = rows.filter((row) => row.layer === layer).map(({ classKey }) => classKey);
    const rest = hiddenKeysOf(store, layer).filter((key) => !keys.includes(key));
    return withHiddenKeys(store, layer, on ? rest : [...rest, ...keys]);
  }, hidden);
}
