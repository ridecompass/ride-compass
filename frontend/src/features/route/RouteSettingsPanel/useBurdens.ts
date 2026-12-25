"use client";

import { useTranslations } from "next-intl";

import { COST_MULTIPLIER_LEVELS, COST_STRENGTH_LEVELS, type CostLevel } from "@/features/route/costPreference";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { AXIS_OFF, DISABLED_LABEL, axisSettingOf, withAxisSetting } from "@/lib/costPreference";
import type { CostPreference } from "@/types/route";
import type { ScaleLevel } from "./LevelRow";

/** 段`levels`を目盛りの段にする。0の段は無効（数えない）。色は詳細設定の道路の段と同じく宣言が配る明るい地の色。 */
function scaleLevels(levels: readonly CostLevel[]): ScaleLevel<string>[] {
  return levels.map(({ value, label, color }) => ({ key: String(value), label, color, off: value === 0 }));
}

const STRENGTH_SCALE = scaleLevels(COST_STRENGTH_LEVELS);
/** 軸ごとの段: 無効（数えない）を先に、続けて倍率の段。 */
const AXIS_SCALE: ScaleLevel<string>[] = [
  { key: AXIS_OFF, label: DISABLED_LABEL, color: null, off: true },
  ...scaleLevels(COST_MULTIPLIER_LEVELS),
];

/** 重く見る度合いを決める負荷1つ（詳細設定の負荷の項目）。 */
interface Burden {
  key: string;
  label: string;
  shortLabel: string | null;
  iconId: string;
  description: string;
  /** 段の並びの読み上げの名前。 */
  scaleLabel: string;
  /** 数えない段を先頭に、軽い順。 */
  levels: readonly ScaleLevel<string>[];
  /** 好み`preference`でのこの負荷の段。 */
  valueOf: (preference: CostPreference) => string;
  /** 好み`preference`のこの負荷を段`value`にしたもの。 */
  withValue: (preference: CostPreference, value: string) => CostPreference;
}

/** 負荷の総合と、費用の軸ごとの負荷。どちらも費用の軸の一覧が届くまで無い。 */
export function useBurdens(): { total: Burden | null; axes: Burden[] } {
  const t = useTranslations("route.settings");
  const catalog = useCostAxisCatalog();
  const totalLens = catalog.lenses?.totalLens ?? null;
  return {
    total:
      totalLens === null
        ? null
        : {
            key: "total",
            label: totalLens.label,
            shortLabel: totalLens.shortLabel,
            iconId: totalLens.iconId,
            description: t("totalGuide", { disabled: DISABLED_LABEL }),
            scaleLabel: t("totalScale", { total: totalLens.label }),
            levels: STRENGTH_SCALE,
            valueOf: (preference) => String(preference.strength),
            withValue: (preference, value) => ({ ...preference, strength: Number(value) }),
          },
    axes: catalog.axes.map((axis) => ({
      key: `axis:${axis.axisId}`,
      label: axis.label,
      shortLabel: axis.shortLabel,
      iconId: axis.iconId,
      description: axis.description,
      scaleLabel: t("axisScale", { axis: axis.label }),
      levels: AXIS_SCALE,
      valueOf: (preference) => String(axisSettingOf(preference, axis.axisId)),
      withValue: (preference, value) =>
        withAxisSetting(preference, axis.axisId, value === AXIS_OFF ? AXIS_OFF : Number(value)),
    })),
  };
}
