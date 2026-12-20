import type { CostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import type { CostPreference } from "@/types/route";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";

/** つまみと倍率の段（値と名前と色。塗らない段は色が無い。backendの宣言）。 */
export interface CostLevel {
  value: number;
  label: string;
  color: string | null;
}

/** 総合のつまみの段。 */
export const COST_STRENGTH_LEVELS: readonly CostLevel[] = routeGenerateConfig.cost_strength_levels;
/** 軸ごとの倍率の段。 */
export const COST_MULTIPLIER_LEVELS: readonly CostLevel[] = routeGenerateConfig.cost_multiplier_levels;

/** 今の費用の軸の一覧`catalog`に無い軸の倍率と無効を捨てた好み（管理で軸を消しても、端末に残った値は消えず、
 * backend は知らない軸を断る。書いていない軸は標準）。一覧が届くまで・失敗の間は今の軸が分からないので、そのまま返す。 */
export function costPreferenceForAxes(preference: CostPreference, catalog: CostAxisCatalog): CostPreference {
  if (!catalog.loaded) return preference;
  const known = new Set(catalog.axes.map((axis) => axis.axisId));
  return {
    ...preference,
    multipliers: Object.fromEntries(Object.entries(preference.multipliers).filter(([axisId]) => known.has(axisId))),
    disabled_axes: preference.disabled_axes.filter((axisId) => known.has(axisId)),
  };
}
