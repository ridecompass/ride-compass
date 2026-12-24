"use client";

import { useTranslations } from "next-intl";
import { type ReactNode, type Ref, useState } from "react";

import { Badge } from "@/components/ui/Badge/Badge";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/Tabs/Tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import {
  AXIS_OFF,
  DISABLED_LABEL,
  STANDARD_COST_FACTOR,
  STANDARD_COST_PREFERENCE,
  axisSettingOf,
  withAxisSetting,
} from "@/lib/costPreference";
import { cn } from "@/lib/cn";
import { avoidanceLevelOf, avoidanceSections, type AvoidanceLevel } from "@/lib/roadAvoidance";
import type { CostPreference, RoadAvoidanceOverride, RoadAvoidanceView } from "@/types/route";
import type { ScaleLevel } from "./LevelRow";
import { AXIS_SCALE, AxesUnusedNote, CostCatalogNotice, STRENGTH_SCALE } from "./RouteSettingsPanel";

/** 負荷のタブ。ほかの値は道路の見出しで、配られた見出しに無ければ最初の見出しを開く。 */
export const BURDEN_TAB = "burden";

/** 段を選ぶ項目（負荷の総合・負荷の種類・道の区分）。 */
interface PickerItem {
  key: string;
  label: string;
  description: string;
  /** 段の並びの読み上げの名前。 */
  scaleLabel: string;
  levels: readonly ScaleLevel<string>[];
  value: string;
  onChange: (value: string) => void;
  /** 標準から変えたか。 */
  changed: boolean;
}

interface DetailsPickerProps {
  tab: string;
  onTabChange: (tab: string) => void;
  /** 開いているタブの要素（呼ぶ側がフォーカスを移す）。 */
  activeTabRef: Ref<HTMLButtonElement>;
  costPreference: CostPreference;
  onCostPreferenceChange: (next: CostPreference) => void;
  avoidance: RoadAvoidanceView;
  roadAvoidance: RoadAvoidanceOverride;
  onRoadAvoidanceChange: (next: RoadAvoidanceOverride) => void;
}

/**
 * スマホの詳細設定の中身。地図を広く残して色を見ながら決められるよう、行を縦に並べず、まとまりをタブ、項目を横に送る札、選んだ項目の段を
 * 色だけのボタンの1行にする。選べない道の行は出さない。
 */
export default function DetailsPicker({ tab, onTabChange, activeTabRef, ...settings }: DetailsPickerProps) {
  const t = useTranslations("route");
  const burdenItems = useBurdenItems(settings.costPreference, settings.onCostPreferenceChange);
  const roadGroups = useRoadGroups(settings);
  const groups = [
    {
      key: BURDEN_TAB,
      label: t("settingsTabs.weights"),
      items: burdenItems,
      notes: (
        <>
          <CostCatalogNotice />
          <AxesUnusedNote costPreference={settings.costPreference} />
        </>
      ),
    },
    ...roadGroups,
  ];
  const active = (groups.find(({ key }) => key === tab) ?? groups[1] ?? groups[0]).key;
  return (
    <Tabs value={active} onValueChange={onTabChange}>
      <TabsList className="[scrollbar-width:none]">
        {groups.map(({ key, label, items }) => {
          const changed = items.filter((item) => item.changed).length;
          return (
            <TabsTrigger
              key={key}
              ref={key === active ? activeTabRef : undefined}
              value={key}
              usage={t("detailsPicker.tabUsage")}
              className="gap-1"
            >
              {label}
              {changed > 0 && (
                <>
                  <Badge variant="count" aria-hidden="true">
                    {changed}
                  </Badge>
                  <span className="sr-only">{t("hardFilter.changed", { count: String(changed) })}</span>
                </>
              )}
            </TabsTrigger>
          );
        })}
      </TabsList>
      {groups.map(({ key, label, items, notes }) => (
        <TabsContent key={key} value={key} className="flex flex-col gap-2 pt-2">
          {notes}
          {items.length > 0 && <ItemPicker label={label} items={items} />}
        </TabsContent>
      ))}
    </Tabs>
  );
}

/** 負荷の総合と、費用の軸ごとの項目（一覧が届くまで無い）。 */
function useBurdenItems(costPreference: CostPreference, onChange: (next: CostPreference) => void): PickerItem[] {
  const t = useTranslations("route.settings");
  const catalog = useCostAxisCatalog();
  const total = catalog.lenses?.totalLens;
  if (!total) return [];
  return [
    {
      key: "total",
      label: total.label,
      description: t("totalGuide", { disabled: DISABLED_LABEL }),
      scaleLabel: t("totalScale", { total: total.label }),
      levels: STRENGTH_SCALE,
      value: String(costPreference.strength),
      onChange: (key) => onChange({ ...costPreference, strength: Number(key) }),
      changed: costPreference.strength !== STANDARD_COST_PREFERENCE.strength,
    },
    ...catalog.axes.map((axis) => {
      const setting = axisSettingOf(costPreference, axis.axisId);
      return {
        key: `axis:${axis.axisId}`,
        label: axis.label,
        description: axis.description,
        scaleLabel: t("axisScale", { axis: axis.label }),
        levels: AXIS_SCALE,
        value: String(setting),
        onChange: (key: string) =>
          onChange(withAxisSetting(costPreference, axis.axisId, key === AXIS_OFF ? AXIS_OFF : Number(key))),
        changed: setting !== STANDARD_COST_FACTOR,
      };
    }),
  ];
}

/** 道路の見出しごとの、選べる行の項目。 */
function useRoadGroups({
  avoidance,
  roadAvoidance,
  onRoadAvoidanceChange,
}: Pick<DetailsPickerProps, "avoidance" | "roadAvoidance" | "onRoadAvoidanceChange">) {
  const t = useTranslations("route.hardFilter");
  const levels = avoidance.levels.map(({ key, name, color }) => ({ key, label: name, color }));
  return avoidanceSections(avoidance)
    .map(({ key, label, rows }) => ({
      key,
      label,
      notes: null as ReactNode,
      items: rows
        .filter((row) => row.selectable)
        .map((row): PickerItem => {
          const level = avoidanceLevelOf(row, roadAvoidance);
          return {
            key: row.key,
            label: row.label,
            description: row.description,
            scaleLabel: t("scale", { label: row.label }),
            levels,
            value: level,
            onChange: (next) => onRoadAvoidanceChange({ ...roadAvoidance, [row.key]: next as AvoidanceLevel }),
            changed: level !== row.default,
          };
        }),
    }))
    .filter(({ items }) => items.length > 0);
}

function ItemPicker({ label, items }: { label: string; items: readonly PickerItem[] }) {
  const t = useTranslations();
  const [chosenKey, setChosenKey] = useState(items[0].key);
  const item = items.find(({ key }) => key === chosenKey) ?? items[0];
  return (
    <>
      <div className="flex items-center gap-2">
        <ToggleGroup
          variant="chips"
          className="min-w-0 flex-1 flex-nowrap overflow-x-auto [scrollbar-width:none]"
          aria-label={label}
          usage={t("route.detailsPicker.itemUsage")}
          value={item.key}
          onValueChange={setChosenKey}
        >
          {items.map((option) => (
            <ToggleGroupItem key={option.key} value={option.key} className="flex-none">
              <span
                aria-hidden="true"
                className="size-2.5 flex-none rounded-full"
                style={{ background: levelColor(option.levels.find(({ key }) => key === option.value)) }}
              />
              {option.label}
              {option.changed && <Badge>{t("route.detailsPicker.changed")}</Badge>}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <InfoPopover triggerAriaLabel={t("common.infoOf", { name: item.label })}>
          <GuideText text={item.description} />
        </InfoPopover>
      </div>
      <div className="flex flex-col gap-1">
        {/* 段の名前は、並びの両端と、選んでいる段だけを、そのボタンの真上に出す（全部を書くと、狭い幅で色の並びが読みにくい）。
            ボタンより長い名前は、板の外や隣の端の名前へ出ないよう、並びの中央の側へ伸ばす。 */}
        <div aria-hidden="true" className="text-caption grid auto-cols-fr grid-flow-col gap-1 text-muted">
          {item.levels.map(({ key, label }, index) => {
            const isEnd = index === 0 || index === item.levels.length - 1;
            return (
              <span
                key={key}
                className={cn("flex min-w-0 whitespace-nowrap", index >= item.levels.length / 2 && "flex-row-reverse")}
              >
                {(key === item.value || isEnd) && (
                  <span
                    className={cn(
                      "mx-auto flex-none",
                      !isEnd && "px-1",
                      key === item.value && "font-bold text-foreground",
                    )}
                  >
                    {label}
                  </span>
                )}
              </span>
            );
          })}
        </div>
        <ToggleGroup
          variant="chips"
          className="grid auto-cols-fr grid-flow-col"
          aria-label={item.scaleLabel}
          usage={t("route.detailsPicker.levelUsage")}
          value={item.value}
          onValueChange={item.onChange}
        >
          {item.levels.map((level) => (
            <ToggleGroupItem
              key={level.key}
              value={level.key}
              aria-label={level.label}
              className="min-w-0 justify-center px-0"
            >
              {/* `svg`で描く（長押し・重ねたときの名前の吹き出しは、アイコンだけの部品に出る）。 */}
              <svg aria-hidden="true" className="h-1.5! w-6!">
                <rect width="100%" height="100%" rx="3" fill={levelColor(level)} />
              </svg>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
    </>
  );
}

/** 段の色。色を持たない段（標準・指定なし）は目立たない色。 */
function levelColor(level: ScaleLevel<string> | undefined): string {
  return level?.color ?? "var(--color-muted)";
}
