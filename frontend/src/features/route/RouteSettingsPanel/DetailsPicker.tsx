"use client";

import { useTranslations } from "next-intl";
import { type Ref, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/Button/Button";
import { Dot } from "@/components/ui/Dot/Dot";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import { WeightIcon } from "@/components/ui/icons/icons";
import { BanIcon, ChosenIcon } from "@/components/ui/icons/lucideIcons";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { TabsContent, TabsList, TabsTrigger } from "@/components/ui/Tabs/Tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { profileDifferenceCount, type ProfileSettings } from "@/features/route/routeProfiles";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { AXIS_OFF, DISABLED_LABEL, axisSettingOf, countsCosts, withAxisSetting } from "@/lib/costPreference";
import { cn } from "@/lib/cn";
import { MAP_OVERLAY_GROUP_LABELS } from "@/lib/mapDisplay/overlayGroups";
import type { MapTheme } from "@/lib/mapTheme";
import {
  avoidanceLevelOf,
  avoidanceSections,
  levelPaintOf,
  type AvoidanceLevel,
  type AvoidanceRow,
} from "@/lib/roadAvoidance";
import type { CostPreference, RoadAvoidanceOverride, RoadAvoidanceView } from "@/types/route";
import { CostCatalogNotice, RoadCatalogNotice } from "./CatalogNotice";
import type { ScaleLevel } from "./LevelRow";
import { AXIS_SCALE, STRENGTH_SCALE } from "./RouteSettingsPanel";

/** スマホの詳細設定のタブ。 */
export type DetailsTab = "burden" | "roads";

interface DetailsValues {
  costPreference: CostPreference;
  avoidance: RoadAvoidanceView;
  roadAvoidance: RoadAvoidanceOverride;
  /** 選んだプリセットの設定。これと違う項目を、変えた項目として見せる。 */
  base: ProfileSettings;
}

/** 行の今の段。配られていない段（端末に残った消えた段）は、地図にも塗らないので既定の段として見せる。 */
function shownLevelOf(row: AvoidanceRow, avoidance: RoadAvoidanceView, roadAvoidance: RoadAvoidanceOverride) {
  const level = avoidanceLevelOf(row, roadAvoidance);
  return avoidance.levels.some(({ key }) => key === level) ? level : row.default;
}

/** スマホの詳細設定のタブの列。選んだプリセットから変えた項目のあるタブに点を付ける。 */
export function DetailsTabs({
  tab,
  activeTabRef,
  costPreference,
  avoidance,
  roadAvoidance,
  base,
}: DetailsValues & {
  tab: DetailsTab;
  /** 開いているタブの要素（呼ぶ側がフォーカスを移す）。 */
  activeTabRef: Ref<HTMLButtonElement>;
}) {
  const t = useTranslations("route");
  const axisIds = useCostAxisCatalog().axes.map(({ axisId }) => axisId);
  const tabs: { key: DetailsTab; label: string; changed: number }[] = [
    {
      key: "burden",
      label: t("settingsTabs.weights"),
      changed: profileDifferenceCount({ ...base, cost_preference: costPreference }, base, axisIds, []),
    },
    {
      key: "roads",
      label: MAP_OVERLAY_GROUP_LABELS.road,
      changed: avoidance.rows.filter(
        (row) => shownLevelOf(row, avoidance, roadAvoidance) !== shownLevelOf(row, avoidance, base.road_avoidance),
      ).length,
    },
  ];
  return (
    <TabsList variant="segmented">
      {tabs.map(({ key, label, changed }) => (
        <TabsTrigger
          key={key}
          ref={key === tab ? activeTabRef : undefined}
          value={key}
          usage={t("detailsPicker.tabUsage")}
          className="relative min-h-8 px-4"
        >
          {label}
          {changed > 0 && (
            <>
              <Dot tone="changed" className="absolute top-0.5 right-0.5 size-1.5" aria-hidden="true" />
              <span className="sr-only">{t("hardFilter.changed", { count: String(changed) })}</span>
            </>
          )}
        </TabsTrigger>
      ))}
    </TabsList>
  );
}

interface DetailsPickerProps extends DetailsValues {
  onCostPreferenceChange: (next: CostPreference) => void;
  onRoadAvoidanceChange: (next: RoadAvoidanceOverride) => void;
  /** 地図の地の明るさ（道の色を、地図に塗る色に合わせる）。 */
  mapTheme: MapTheme;
}

/**
 * スマホの詳細設定の中身。1つのタブで全部の項目と今の段を見渡して、その場で変える: 負荷は積んだ分銅の高さ、道路は避け方の色を付けた
 * 道の名前。選べない道は出さない。
 */
export default function DetailsPicker({
  costPreference,
  onCostPreferenceChange,
  avoidance,
  roadAvoidance,
  onRoadAvoidanceChange,
  base,
  mapTheme,
}: DetailsPickerProps) {
  return (
    // 2つのタブの中身を同じ升目に重ね、板の高さを高いほうにそろえる（切り替えてもタブの位置が動かない）。
    <div className="grid *:col-start-1 *:row-start-1 *:min-w-0 *:data-[state=inactive]:invisible">
      <TabsContent forceMount value={"burden" satisfies DetailsTab} className="flex flex-col gap-2">
        <CostCatalogNotice />
        <BurdenStacks
          burdens={useBurdens(costPreference, base.cost_preference, onCostPreferenceChange)}
          axesUnused={!countsCosts(costPreference)}
        />
      </TabsContent>
      <TabsContent forceMount value={"roads" satisfies DetailsTab} className="pt-0.5">
        <RoadCatalogNotice />
        <RoadTable
          avoidance={avoidance}
          mapTheme={mapTheme}
          levelOf={(row) => shownLevelOf(row, avoidance, roadAvoidance)}
          baseLevelOf={(row) => shownLevelOf(row, avoidance, base.road_avoidance)}
          onLevelChange={(row, level) => onRoadAvoidanceChange({ ...roadAvoidance, [row.key]: level })}
        />
      </TabsContent>
    </div>
  );
}

/** 重く見る度合いを決める負荷1つ。 */
interface Burden {
  key: string;
  label: string;
  shortLabel: string | null;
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
function useBurdens(
  costPreference: CostPreference,
  base: CostPreference,
  onChange: (next: CostPreference) => void,
): Burden[] {
  const t = useTranslations("route.settings");
  const catalog = useCostAxisCatalog();
  const total = catalog.lenses?.totalLens;
  if (!total) return [];
  return [
    {
      key: "total",
      label: total.label,
      shortLabel: total.shortLabel,
      description: t("totalGuide", { disabled: DISABLED_LABEL }),
      scaleLabel: t("totalScale", { total: total.label }),
      levels: STRENGTH_SCALE,
      value: String(costPreference.strength),
      onChange: (key) => onChange({ ...costPreference, strength: Number(key) }),
      changed: costPreference.strength !== base.strength,
    },
    ...catalog.axes.map((axis) => {
      const setting = axisSettingOf(costPreference, axis.axisId);
      return {
        key: `axis:${axis.axisId}`,
        label: axis.label,
        shortLabel: axis.shortLabel,
        description: axis.description,
        scaleLabel: t("axisScale", { axis: axis.label }),
        levels: AXIS_SCALE,
        value: String(setting),
        onChange: (key: string) =>
          onChange(withAxisSetting(costPreference, axis.axisId, key === AXIS_OFF ? AXIS_OFF : Number(key))),
        changed: setting !== axisSettingOf(base, axis.axisId),
      };
    }),
  ];
}

/** 負荷ごとに分銅を積んだ列。同じ幅の列を底をそろえて並べ、列の高さで重く見る度合いを比べさせる。先頭の総合は全部に掛かるので線で分け、
 * 総合が無効の間（`axesUnused`）はほかの列を淡くする（選べるまま）。収まらない数なら横へ送る。 */
function BurdenStacks({ burdens, axesUnused }: { burdens: readonly Burden[]; axesUnused: boolean }) {
  const t = useTranslations();
  if (burdens.length === 0) return null;
  const [totalLevels, axisLevels] = [burdens[0].levels.length, burdens[1]?.levels.length ?? 0];
  return (
    // 行は上から、総合の列だけが使う空き（知らせを置く）・分銅・名前。高さが余れば分銅の段を広げ、段の数で配って総合の段とそろえる。
    <div
      className="text-caption grid flex-1 overflow-x-auto"
      style={{
        gridTemplateColumns: `repeat(${burdens.length}, minmax(3rem, 1fr))`,
        gridTemplateRows: `${totalLevels - axisLevels}fr ${axisLevels}fr auto`,
      }}
    >
      {burdens.map(({ key, label, shortLabel, description, scaleLabel, levels, value, onChange, changed }, column) => {
        const at = levels.findIndex((level) => level.key === value);
        const isTotal = column === 0;
        const unused = axesUnused && !isTotal;
        return (
          <div
            key={key}
            className={cn(
              "grid grid-rows-subgrid justify-items-center",
              isTotal ? "row-span-3 row-start-1 border-r border-border" : "row-span-2 row-start-2",
              unused && "opacity-50",
            )}
            style={{ gridColumn: column + 1 }}
          >
            <ToggleGroup
              variant="bare"
              className={cn("flex w-full flex-col", isTotal && "row-span-2")}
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
                      className={cn("flex-1", on ? "text-foreground" : "text-border-strong")}
                    >
                      {level.off ? <BanIcon size={14} /> : <WeightIcon filled={on} />}
                    </ToggleGroupItem>
                  );
                })
                // 重い段を上に置く（矢印キーの向きも見た目に合う）。
                .reverse()}
            </ToggleGroup>
            <span className="relative inline-flex self-start">
              <InfoPopover
                triggerAriaLabel={t("common.infoOf", { name: label })}
                triggerClassName={cn(
                  "text-caption items-start text-foreground shrink whitespace-normal underline decoration-dotted underline-offset-2",
                  // 数えない負荷は名前も淡くする（総合の無効で列ごと淡い間は重ねない）。
                  !unused && value === AXIS_OFF && "opacity-50",
                )}
                triggerContent={shortLabel ?? label}
              >
                {/* 列の名前は略すことがあるので、元の名前から出す。 */}
                <span className="block font-bold">{label}</span>
                <GuideText text={description} />
              </InfoPopover>
              {changed && <Dot tone="changed" placement="corner" className="-right-1.5 size-1.5" aria-hidden="true" />}
            </span>
          </div>
        );
      })}
      {axesUnused && burdens.length > 1 && (
        <p role="status" className="col-start-2 -col-end-1 row-start-1 pl-1.5">
          {t("route.settings.axesUnused", { total: burdens[0].label, disabled: DISABLED_LABEL })}
        </p>
      )}
    </div>
  );
}

/** 道の名前を、地図の道路の層と同じ見出しごとに並べた表。道の地は今の避け方の色。 */
function RoadTable({
  avoidance,
  mapTheme,
  levelOf,
  baseLevelOf,
  onLevelChange,
}: {
  avoidance: RoadAvoidanceView;
  mapTheme: MapTheme;
  levelOf: (row: AvoidanceRow) => AvoidanceLevel;
  /** 選んだプリセットでの避け方。 */
  baseLevelOf: (row: AvoidanceRow) => AvoidanceLevel;
  onLevelChange: (row: AvoidanceRow, level: AvoidanceLevel) => void;
}) {
  const levels = avoidance.levels.map(({ key, name, color }) => ({
    key,
    name,
    color: color === null ? null : (levelPaintOf(avoidance, key, mapTheme)?.color ?? null),
  }));
  // 見出しと同じ名前の道1つだけの見出しは、名前を2度書かず、前の行の続きに置く。
  const lines: ReturnType<typeof avoidanceSections>[] = [];
  for (const section of avoidanceSections({ ...avoidance, rows: avoidance.rows.filter((row) => row.selectable) })) {
    const alone = section.rows.length === 1 && section.rows[0].label === section.label;
    if (alone && lines.length > 0) lines[lines.length - 1].push(section);
    else lines.push([section]);
  }
  return (
    <div className="text-caption grid grid-cols-[max-content_1fr] gap-x-2 divide-y divide-border">
      {lines.map((line) => (
        <div key={line[0].key} className="col-span-2 grid grid-cols-subgrid py-0.75">
          <span aria-hidden="true" className="leading-6 font-bold text-muted">
            {line[0].short_label ?? line[0].label}
          </span>
          <div className="flex min-w-0 flex-wrap gap-x-3 gap-y-0.75">
            {line.map((section) => (
              <div key={section.key} role="group" aria-label={section.label} className="flex flex-wrap gap-0.75">
                {section.rows.map((row) => (
                  <RoadChip
                    key={row.key}
                    row={row}
                    levels={levels}
                    level={levelOf(row)}
                    changed={levelOf(row) !== baseLevelOf(row)}
                    onLevelChange={(level) => onLevelChange(row, level)}
                  />
                ))}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** 道1つ。押すと、道の説明と避け方の一覧を開き、1つ押すと決めて閉じる。 */
function RoadChip({
  row,
  levels,
  level: levelKey,
  changed,
  onLevelChange,
}: {
  row: AvoidanceRow;
  /** 選べる避け方。`color`は地図に塗る色（色を持たない段は`null`）。 */
  levels: readonly { key: AvoidanceLevel; name: string; color: string | null }[];
  level: AvoidanceLevel;
  changed: boolean;
  onLevelChange: (level: AvoidanceLevel) => void;
}) {
  const t = useTranslations("route");
  const [open, setOpen] = useState(false);
  const chipRef = useRef<HTMLButtonElement>(null);
  // 一覧は、押した道の右から、画面の下の縁に付けて開く（道の上に開くと、色の変わる地図を隠す）。
  const anchor = useMemo(
    () => ({
      current: {
        getBoundingClientRect: () =>
          new DOMRect(chipRef.current?.getBoundingClientRect().right, document.documentElement.clientHeight),
      },
    }),
    [],
  );
  const level = levels.find(({ key }) => key === levelKey);
  const name = t("detailsPicker.roadName", { name: row.label, level: level?.name ?? "" });
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor virtualRef={anchor} />
      <PopoverTrigger asChild>
        <Button
          ref={chipRef}
          variant="ghost"
          size="bare"
          aria-label={changed ? t("detailsPicker.changedName", { name }) : name}
          usage={t("detailsPicker.roadUsage")}
          className={cn(
            "relative rounded-sm bg-surface-hover px-1.5 font-[inherit] text-foreground data-[state=open]:outline-2 data-[state=open]:outline-offset-1 data-[state=open]:outline-accent-strong",
            level?.color && "font-bold",
          )}
          // 色を持たない段（通る）は地の色のまま。
          style={
            level?.color
              ? {
                  background: `color-mix(in srgb, ${level.color} 42%, var(--color-surface-hover))`,
                  borderColor: level.color,
                }
              : undefined
          }
        >
          {row.short_label ?? row.label}
          {changed && <Dot tone="changed" placement="corner" className="size-2" aria-hidden="true" />}
        </Button>
      </PopoverTrigger>
      <PopoverContent scroll side="top" align="start" className="w-50 p-0" aria-label={row.label}>
        <div className="border-b border-border px-2.5 pt-1.5 pb-1">
          {/* 表の名前は略すことがあるので、元の名前から出す。 */}
          <span className="text-hint block font-bold">{row.label}</span>
          <span className="text-caption block text-muted">
            <GuideText text={row.description} />
          </span>
        </div>
        <ToggleGroup
          variant="radioList"
          aria-label={t("hardFilter.scale", { label: row.label })}
          usage={t("detailsPicker.levelUsage")}
          value={levelKey}
          onValueChange={(next) => onLevelChange(next as AvoidanceLevel)}
        >
          {levels.map(({ key, name: levelName, color }) => (
            <ToggleGroupItem
              key={key}
              value={key}
              className="text-hint min-h-6.5 gap-2 px-2.5 py-0"
              // 今の段を押しても閉じる。
              onClick={() => setOpen(false)}
            >
              <span
                aria-hidden="true"
                className={cn("size-2.5 rounded-full", color === null && "border border-muted")}
                style={{ background: color ?? undefined }}
              />
              {levelName}
              {key === levelKey && (
                <span aria-hidden="true" className="ml-auto inline-flex">
                  <ChosenIcon />
                </span>
              )}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </PopoverContent>
    </Popover>
  );
}
