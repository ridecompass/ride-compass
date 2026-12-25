"use client";

import { useTranslations } from "next-intl";

import { GuideText } from "@/components/ui/GuideText/GuideText";
import { List } from "@/components/ui/List/List";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import { axisIconFor } from "@/components/ui/icons/axisIconPalette";
import { COST_MULTIPLIER_LEVELS } from "@/features/route/costPreference";
import {
  AXIS_OFF,
  DISABLED_LABEL,
  STANDARD_COST_FACTOR,
  STANDARD_COST_PREFERENCE,
  axisSettingOf,
  countsCosts,
} from "@/lib/costPreference";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import type { CostPreference } from "@/types/route";
import { Button } from "@/components/ui/Button/Button";
import LevelRow from "./LevelRow";
import { cn } from "@/lib/cn";
import { Callout } from "@/components/ui/Callout/Callout";
import { CostCatalogNotice } from "./CatalogNotice";
import DetailsGroupHeader from "./DetailsGroupHeader";
import { useBurdens } from "./useBurdens";

// 部品にせず関数で描く。部品の本体で`axisIconFor`の戻りを描くとreact-hooks/static-componentsが誤検知し、
// パネルの本体の中で部品を定義すると、描き直しのたびにアイコンが作り直される。
function renderIcon(iconId: string) {
  const Icon = axisIconFor(iconId);
  return <Icon size={14} />;
}

const STANDARD_LABEL = COST_MULTIPLIER_LEVELS.find(({ value }) => value === STANDARD_COST_FACTOR)?.label;

interface RouteSettingsPanelProps {
  costPreference: CostPreference;
  onCostPreferenceChange: (next: CostPreference) => void;
}

// 行の頭の絵を印の列に置き、名前を名前の列から始める（並びの間は印の列の後だけ広げる）。
const markColumn = "mr-1 inline-flex w-mark flex-none justify-center";

/** 詳細設定の「負荷」のまとまり。一番上の総合のレンズの行で負荷の全部を数える割合を選び、その下で費用の軸ごとに、割合の段か無効（数えない）を選ぶ。 */
export default function RouteSettingsPanel({ costPreference, onCostPreferenceChange }: RouteSettingsPanelProps) {
  const t = useTranslations();
  const catalog = useCostAxisCatalog();
  const { total, axes } = useBurdens();
  const standard = catalog.axes.every((axis) => axisSettingOf(costPreference, axis.axisId) === STANDARD_COST_FACTOR);

  return (
    <div className="text-body flex flex-col gap-2">
      <DetailsGroupHeader
        title={t("route.settingsTabs.weights")}
        actions={
          total !== null &&
          axes.length > 0 && (
            <Button
              usage={t("route.settings.resetUsage", { standard: STANDARD_LABEL ?? "", total: total.label })}
              variant="text"
              size="sm"
              disabled={standard}
              onClick={() => onCostPreferenceChange({ ...STANDARD_COST_PREFERENCE, strength: costPreference.strength })}
            >
              {t("route.settings.reset")}
            </Button>
          )
        }
      />
      <CostCatalogNotice />
      {total !== null && (
        <LevelRow
          className="pb-1.5 border-b border-border"
          aria-label={total.scaleLabel}
          usage={t("route.settings.totalScaleUsage")}
          levels={total.levels}
          value={total.valueOf(costPreference)}
          onChange={(key) => onCostPreferenceChange(total.withValue(costPreference, key))}
          name={
            <>
              {/* 地図のレンズの総合と同じ絵。 */}
              <span aria-hidden="true" className={markColumn}>
                {renderIcon(total.iconId)}
              </span>
              <span className="font-bold">{total.label}</span>
              <InfoPopover triggerAriaLabel={t("common.infoOf", { name: total.label })}>
                <GuideText text={total.description} />
              </InfoPopover>
            </>
          }
        />
      )}
      {!countsCosts(costPreference) && total !== null && axes.length > 0 && (
        <Callout tone="info" role="status">
          {t("route.settings.axesUnused", { total: total.label, disabled: DISABLED_LABEL })}
        </Callout>
      )}
      <List className={cn(!countsCosts(costPreference) && "opacity-50")}>
        {axes.map((axis) => {
          const value = axis.valueOf(costPreference);
          return (
            <li key={axis.key}>
              <LevelRow
                aria-label={axis.scaleLabel}
                usage={t("route.settings.axisScaleUsage")}
                levels={axis.levels}
                value={value}
                onChange={(key) => onCostPreferenceChange(axis.withValue(costPreference, key))}
                name={
                  // 無効の軸は、絵と名前を薄くして数えていないことを見せる（選ぶつまみは薄めない）。
                  <span className={cn("flex min-w-0 flex-1 items-center gap-1", value === AXIS_OFF && "opacity-50")}>
                    <span aria-hidden="true" className={markColumn}>
                      {renderIcon(axis.iconId)}
                    </span>
                    <InfoPopover
                      label={<GuideText text={axis.label} />}
                      triggerAriaLabel={t("common.infoOf", { name: axis.label })}
                    >
                      <GuideText text={axis.description} />
                    </InfoPopover>
                  </span>
                }
              />
            </li>
          );
        })}
      </List>
    </div>
  );
}
