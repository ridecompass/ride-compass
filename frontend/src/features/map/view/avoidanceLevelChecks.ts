/** 道路の色を避け方ごとにしている間の、避け方の段ごとのチェック。段のチェックは、組んだ段（道が当たる行の段を探索と同じに組んだ段）が
 * その段になる道を塗るかで、凡例で隠す鍵の保存先（`HiddenLegendKeys`）の`AVOIDANCE_LEVELS_LEGEND_KEY`に、塗らない段を覚える。
 * 行の段で選ぶと、2つ以上の行に当たる道は組んだ段の色で塗られるので、選んだ段と違う色の道が残る。 */
import { levelPaintOf, type AvoidanceLevel } from "@/lib/roadAvoidance";
import type { MapTheme } from "@/lib/mapTheme";
import type { RoadAvoidanceView } from "@/types/route";

import { hiddenKeysOf, withHiddenKeys } from "./legendFilters";
import type { HiddenLegendKeys } from "./mapLook";

/** 凡例で隠す鍵の保存先で、塗らない段を覚える鍵。 */
export const AVOIDANCE_LEVELS_LEGEND_KEY = "road-avoidance-levels";

/** 段が全部塗られる（真）・全部塗られない（偽）・一部だけ塗られる（`indeterminate`）。 */
export type LevelCheckState = boolean | "indeterminate";

/** 段1つのチェック。 */
export interface LevelCheck {
  readonly key: AvoidanceLevel;
  readonly name: string;
  readonly color: string;
  readonly checked: boolean;
}

/** 組んだ段が塗らない段。 */
export function hiddenLevelsOf(hidden: HiddenLegendKeys): readonly string[] {
  return hiddenKeysOf(hidden, AVOIDANCE_LEVELS_LEGEND_KEY);
}

/** 段ごとのチェック（並びは詳細設定の道路の段の並び）と、全部の段のチェック。 */
export function levelChecksOf(
  avoidance: RoadAvoidanceView,
  theme: MapTheme,
  hidden: HiddenLegendKeys,
): { readonly levels: readonly LevelCheck[]; readonly all: LevelCheckState } {
  const hiddenLevels = hiddenLevelsOf(hidden);
  const levels = avoidance.levels.flatMap(({ key }) => {
    const paint = levelPaintOf(avoidance, key, theme);
    return paint ? [{ key, ...paint, checked: !hiddenLevels.includes(key) }] : [];
  });
  const shown = levels.filter(({ checked }) => checked).length;
  return { levels, all: shown === levels.length ? true : shown === 0 ? false : "indeterminate" };
}

/** 段`level`（null は全部の段）のチェックを`on`にしたあとの、凡例で隠す鍵。ほかの鍵は変えない。 */
export function hiddenAfterLevelCheck(
  avoidance: RoadAvoidanceView,
  hidden: HiddenLegendKeys,
  level: AvoidanceLevel | null,
  on: boolean,
): HiddenLegendKeys {
  const keys: readonly string[] = level === null ? avoidance.levels.map(({ key }) => key) : [level];
  const rest = hiddenLevelsOf(hidden).filter((key) => !keys.includes(key));
  return withHiddenKeys(hidden, AVOIDANCE_LEVELS_LEGEND_KEY, on ? rest : [...rest, ...keys]);
}
