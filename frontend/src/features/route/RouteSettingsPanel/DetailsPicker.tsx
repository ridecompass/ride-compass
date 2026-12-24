"use client";

import { useTranslations } from "next-intl";
import { type ReactNode, type Ref, useState } from "react";

import { Button } from "@/components/ui/Button/Button";
import { Dot } from "@/components/ui/Dot/Dot";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import { WeightIcon } from "@/components/ui/icons/icons";
import { BanIcon } from "@/components/ui/icons/lucideIcons";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import { ShortLabel } from "@/components/ui/ShortLabel/ShortLabel";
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
import { avoidanceLevelOf, avoidanceSections, type AvoidanceLevel, type AvoidanceRow } from "@/lib/roadAvoidance";
import type { CostPreference, RoadAvoidanceOverride, RoadAvoidanceView } from "@/types/route";
import type { ScaleLevel } from "./LevelRow";
import { AXIS_SCALE, AxesUnusedNote, CostCatalogNotice, STRENGTH_SCALE } from "./RouteSettingsPanel";

/** 負荷のタブ。ほかの値は道路の見出しで、配られた見出しに無ければ最初の見出しを開く。 */
export const BURDEN_TAB = "burden";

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

interface DetailsGroup {
  key: string;
  label: string;
  shortLabel: string | null;
  /** 標準から変えた項目の数。 */
  changed: number;
  body: ReactNode;
}

/**
 * スマホの詳細設定の中身。まとまりをタブにし、1つのタブで全部の項目と今の段を見渡して、その場で変える: 負荷は積んだ分銅の高さ、
 * 道路は避け方の行に入っている道の名前。選べない道は出さない。
 */
export default function DetailsPicker({
  tab,
  onTabChange,
  activeTabRef,
  costPreference,
  onCostPreferenceChange,
  avoidance,
  roadAvoidance,
  onRoadAvoidanceChange,
}: DetailsPickerProps) {
  const t = useTranslations("route");
  const burdens = useBurdens(costPreference, onCostPreferenceChange);
  const groups: DetailsGroup[] = [
    {
      key: BURDEN_TAB,
      label: t("settingsTabs.weights"),
      shortLabel: null,
      changed: burdens.filter(({ changed }) => changed).length,
      body: (
        <>
          <CostCatalogNotice />
          <AxesUnusedNote costPreference={costPreference} />
          <BurdenStacks burdens={burdens} />
        </>
      ),
    },
  ];
  // 配られていない段（端末に残った消えた段）の道は、どの行にも入らず選び直せなくなるので、既定の行に出す。
  const levelOf = (row: AvoidanceRow) => {
    const level = avoidanceLevelOf(row, roadAvoidance);
    return avoidance.levels.some(({ key }) => key === level) ? level : row.default;
  };
  for (const { key, label, short_label: shortLabel, rows } of avoidanceSections(avoidance)) {
    const selectable = rows.filter((row) => row.selectable);
    if (selectable.length === 0) continue;
    groups.push({
      key,
      label,
      shortLabel,
      changed: selectable.filter((row) => levelOf(row) !== row.default).length,
      body: (
        <RoadLevels
          levels={avoidance.levels}
          rows={selectable}
          levelOf={levelOf}
          onLevelChange={(row, level) => onRoadAvoidanceChange({ ...roadAvoidance, [row.key]: level })}
        />
      ),
    });
  }
  const active = (groups.find(({ key }) => key === tab) ?? groups[1] ?? groups[0]).key;
  return (
    <Tabs value={active} onValueChange={onTabChange}>
      <TabsList className="grid auto-cols-[minmax(max-content,1fr)] grid-flow-col gap-0">
        {groups.map(({ key, label, shortLabel, changed }) => (
          <TabsTrigger
            key={key}
            ref={key === active ? activeTabRef : undefined}
            value={key}
            usage={t("detailsPicker.tabUsage")}
            className="relative min-h-7.5 justify-center px-0"
          >
            <ShortLabel label={label} short={shortLabel} />
            {changed > 0 && (
              <>
                <Dot tone="warning" className="absolute top-1 right-1 size-1.5" aria-hidden="true" />
                <span className="sr-only">{t("hardFilter.changed", { count: String(changed) })}</span>
              </>
            )}
          </TabsTrigger>
        ))}
      </TabsList>
      {groups.map(({ key, body }) => (
        <TabsContent key={key} value={key} className="flex flex-col gap-2 pt-1.5">
          {body}
        </TabsContent>
      ))}
    </Tabs>
  );
}

/** 重く見る度合いを決める負荷1つ。 */
interface Burden {
  key: string;
  label: string;
  description: string;
  /** 段の並びの読み上げの名前。 */
  scaleLabel: string;
  /** 数えない段を先頭に、軽い順。 */
  levels: readonly ScaleLevel<string>[];
  value: string;
  onChange: (value: string) => void;
  changed: boolean;
}

/** 負荷の総合と、費用の軸ごとの負荷（一覧が届くまで無い）。 */
function useBurdens(costPreference: CostPreference, onChange: (next: CostPreference) => void): Burden[] {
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

/** 負荷ごとに分銅を積んだ列。底をそろえて並べ、列の高さで重く見る度合いを比べさせる。先頭の総合は全部に掛かるので線で分ける。
 * 収まらない数なら横へ送る。 */
function BurdenStacks({ burdens }: { burdens: readonly Burden[] }) {
  const t = useTranslations();
  return (
    <div className="flex items-end overflow-x-auto">
      {burdens.map(({ key, label, description, scaleLabel, levels, value, onChange, changed }) => {
        const at = levels.findIndex((level) => level.key === value);
        return (
          <div
            key={key}
            className="flex min-w-6 shrink-0 grow flex-col items-center gap-0.5 not-first:pl-1 first:border-r first:border-border first:pr-1"
          >
            <ToggleGroup
              variant="bare"
              className="flex w-full flex-col"
              aria-label={changed ? t("route.detailsPicker.changedName", { name: scaleLabel }) : scaleLabel}
              usage={t("route.detailsPicker.weightUsage", { disabled: DISABLED_LABEL })}
              value={value}
              onValueChange={onChange}
            >
              {levels
                .map((level, index) => {
                  const on = level.off ? at === index : index <= at;
                  return (
                    <ToggleGroupItem
                      key={level.key}
                      value={level.key}
                      aria-label={level.label}
                      className={on ? "text-foreground" : "text-border-strong"}
                    >
                      {level.off ? <BanIcon size={14} /> : <WeightIcon filled={on} />}
                    </ToggleGroupItem>
                  );
                })
                // 重い段を上に置く（矢印キーの向きも見た目に合う）。
                .reverse()}
            </ToggleGroup>
            <span className="relative inline-flex">
              <InfoPopover
                triggerAriaLabel={t("common.infoOf", { name: label })}
                triggerClassName="text-caption text-foreground shrink whitespace-normal underline decoration-dotted underline-offset-2"
                triggerContent={label}
              >
                <GuideText text={description} />
              </InfoPopover>
              {changed && <Dot tone="warning" placement="corner" className="-right-1.5 size-1.5" aria-hidden="true" />}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** 避け方の行に、その避け方にした道の名前を入れた表。道を選んで行を押すと、その行へ移る。 */
function RoadLevels({
  levels,
  rows,
  levelOf,
  onLevelChange,
}: Pick<RoadAvoidanceView, "levels" | "rows"> & {
  levelOf: (row: AvoidanceRow) => AvoidanceLevel;
  onLevelChange: (row: AvoidanceRow, level: AvoidanceLevel) => void;
}) {
  const t = useTranslations();
  const [chosenKey, setChosenKey] = useState(rows[0].key);
  const chosen = rows.find(({ key }) => key === chosenKey) ?? rows[0];
  return (
    <div
      className="text-caption grid grid-cols-[max-content_1fr] overflow-hidden rounded-sm border border-border"
      style={{ gridTemplateRows: `repeat(${levels.length}, auto)` }}
    >
      {/* 行は全部を押せる所にし、道の名前をその上に重ねる。段の組の中に道のボタンを入れると、組へ入ったフォーカスが選んだ段へ送られ、
          Shift+Tab で前へ抜けられない。 */}
      <ToggleGroup
        variant="bare"
        className="col-span-2 col-start-1 row-start-1 -row-end-1 grid grid-cols-subgrid grid-rows-subgrid"
        aria-label={t("route.hardFilter.scale", { label: chosen.label })}
        usage={t("route.detailsPicker.levelUsage")}
        value={levelOf(chosen)}
        onValueChange={(next) => onLevelChange(chosen, next as AvoidanceLevel)}
      >
        {levels.map((level, index) => (
          <ToggleGroupItem
            key={level.key}
            value={level.key}
            className={cn(
              "col-span-2 grid grid-cols-subgrid items-start border-l-5 text-left data-[state=on]:bg-accent-soft",
              index > 0 && "border-t border-t-border",
            )}
            // 色を持たない段（通る）は目立たない色。
            style={{ borderLeftColor: level.color ?? "var(--color-muted)" }}
          >
            <span className="px-2 leading-6 font-bold whitespace-nowrap">{level.name}</span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {levels.map((level, index) => (
        <div
          key={level.key}
          className={cn(
            "pointer-events-none relative col-start-2 flex min-w-0 flex-wrap",
            index > 0 && "border-t border-transparent",
          )}
          style={{ gridRow: index + 1 }}
        >
          {rows
            .filter((row) => levelOf(row) === level.key)
            .map((row) => {
              const isChosen = row.key === chosen.key;
              const isChanged = level.key !== row.default;
              return (
                <span
                  key={row.key}
                  className={cn(
                    "pointer-events-auto relative inline-flex items-center rounded-sm",
                    isChosen && "bg-accent pr-1 font-bold text-white",
                  )}
                >
                  <Button
                    variant="ghost"
                    size="bare"
                    aria-pressed={isChosen}
                    aria-label={isChanged ? t("route.detailsPicker.changedName", { name: row.label }) : row.label}
                    usage={t("route.detailsPicker.roadUsage")}
                    className="px-1.25 font-[inherit] text-inherit hover:enabled:bg-transparent hover:enabled:text-inherit"
                    onClick={() => setChosenKey(row.key)}
                  >
                    {row.short_label ?? row.label}
                  </Button>
                  {isChosen && (
                    <InfoPopover
                      triggerAriaLabel={t("common.infoOf", { name: row.label })}
                      triggerClassName="text-inherit aria-expanded:text-inherit"
                    >
                      {/* 表の名前は略すことがあるので、元の名前から出す。 */}
                      <span className="block font-bold">{row.label}</span>
                      <GuideText text={row.description} />
                    </InfoPopover>
                  )}
                  {isChanged && (
                    <Dot tone="warning" placement="corner" className="top-0.5 right-0 size-1.5" aria-hidden="true" />
                  )}
                </span>
              );
            })}
        </div>
      ))}
    </div>
  );
}
