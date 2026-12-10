"use client";

import { useTranslations } from "next-intl";

import Disclosure, { DisclosureChevron } from "@/components/Disclosure/Disclosure";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import { Badge } from "@/components/ui/Badge/Badge";
import { Button } from "@/components/ui/Button/Button";
import { Checkbox } from "@/components/ui/Checkbox/Checkbox";
import { Dot } from "@/components/ui/Dot/Dot";
import { MarkLegend, MarkLegendItem } from "@/components/ui/MarkLegend/MarkLegend";
import { textVariants } from "@/components/ui/Text/Text";
import {
  avoidanceLevelOf,
  isPainted,
  STANDARD_ROAD_AVOIDANCE,
  type AvoidanceLevel,
  type AvoidanceRow,
  type RoadTabMap,
} from "@/lib/roadAvoidance";
import { translate } from "@/i18n/config";
import { cn } from "@/lib/cn";
import LevelRow, { type ScaleLevel } from "./LevelRow";
import type { RoadAvoidanceOverride, RoadAvoidanceView } from "@/types/route";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";

// 「ルート設定」区分の「道路」タブ。道の区分の行ごとに、避け方の段を目盛りで選ぶ。行は画面の設定が配る見出しごとにまとめ、
// 選べない行（自転車が通れない道）は目盛りを並べず「いつも通らない道」に名前だけを並べる。行・段の名前と色は画面の設定が配る。
// 並びの上の「地図に表示」は、このタブを出している間に段を地図の道に塗るかを選ぶ。

interface HardFilterPanelProps {
  /** 行（選べない行を含む）・段と、行をまとめる見出し（画面の設定が配る。届くまでは行も段も無い）。 */
  avoidance: RoadAvoidanceView;
  /** 選んだ段（選んでいない行は無い）。 */
  roadAvoidance: RoadAvoidanceOverride;
  onRoadAvoidanceChange: (next: RoadAvoidanceOverride) => void;
  /** 「地図に表示」（このタブを出している間、段を地図の道に塗るか）と、塗れない理由。地図の無い所（管理画面のひな形の編集）では
   * 渡さず、「地図に表示」を出さない。 */
  roadTabMap?: RoadTabMap;
}

export default function HardFilterPanel({
  avoidance,
  roadAvoidance,
  onRoadAvoidanceChange,
  roadTabMap,
}: HardFilterPanelProps) {
  const t = useTranslations();
  const { levels } = avoidance;
  const levelOf = (row: AvoidanceRow) => avoidanceLevelOf(row, roadAvoidance);
  const selectable = avoidance.rows.filter((row) => row.selectable);
  const fixed = avoidance.rows.filter((row) => !row.selectable);
  // 選べる行を見出しごとにまとめる（並びは見出しの並び、その中は行の並び）。
  const sections = avoidance.sections
    .map((section) => ({ ...section, rows: selectable.filter((row) => row.heading === section.key) }))
    .filter(({ rows }) => rows.length > 0);
  const customized = (row: AvoidanceRow) => levelOf(row) !== row.default;
  const standard = !selectable.some(customized);
  return (
    <div className="flex flex-col">
      {/* 「地図に表示」と段の凡例を1行に並べ、収まらない幅でだけ凡例を折り返す。 */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-1">
        {roadTabMap !== undefined && (
          <label className={cn("text-body", "flex items-center gap-2")} data-usage={t("route.hardFilter.mapUsage")}>
            {/* 押せる四方の中に描いた四角を印の列に置く（四方の広さと印の列の幅の差の半分ずつ、両側へ出す）。 */}
            <span className="-mx-1.75 flex">
              <Checkbox
                checked={roadTabMap.on}
                onCheckedChange={roadTabMap.onChange}
                aria-label={t("route.hardFilter.map")}
              />
            </span>
            {t("route.hardFilter.map")}
          </label>
        )}
        {/* 地図の色が段のどれかを、行と見出しに出る段の名前で見せる。 */}
        <MarkLegend role="group" aria-label={t("route.hardFilter.legend")}>
          {levels.filter(isPainted).map(({ key, name, color }) => (
            <MarkLegendItem key={key}>
              <Dot tone="none" style={{ backgroundColor: color }} />
              <span>{name}</span>
            </MarkLegendItem>
          ))}
        </MarkLegend>
      </div>
      {roadTabMap !== undefined && roadTabMap.notice !== null && (
        <p className={cn(textVariants({ variant: "note" }), "pb-1")} role="status">
          {roadTabMap.notice}
        </p>
      )}
      {fixed.length > 0 && (
        <Disclosure
          className={cn("py-0.5", "border-t border-border")}
          triggerClassName={cn("text-body", "group flex items-center gap-2 py-1", "font-bold")}
          bodyClassName="pb-1.5 pl-name"
          usage={t("route.hardFilter.sectionUsage")}
          summary={
            <>
              <span className="inline-flex w-mark flex-none justify-center">
                <DisclosureChevron />
              </span>
              <span>{t("route.hardFilter.alwaysExcluded")}</span>
            </>
          }
        >
          <p className="text-body">
            {fixed.map((row, index) => (
              <span key={row.key}>
                {index > 0 && t("route.hardFilter.alwaysExcludedSeparator")}
                <RowName label={row.label} description={row.description} customized={false} />
              </span>
            ))}
          </p>
        </Disclosure>
      )}
      {sections.map(({ key, label, rows }) => {
        const changed = rows.filter(customized).length;
        return (
          <Disclosure
            key={key}
            className={cn("py-0.5", "border-t border-border")}
            triggerClassName={cn("text-body", "group flex items-center gap-2 py-1", "font-bold")}
            bodyClassName="flex flex-col pb-1.5 pl-name"
            usage={t("route.hardFilter.sectionUsage")}
            summary={
              <>
                <span className="inline-flex w-mark flex-none justify-center">
                  <DisclosureChevron />
                </span>
                <span>{label}</span>
                {changed > 0 && (
                  <Badge variant="outline">{t("route.hardFilter.changed", { count: String(changed) })}</Badge>
                )}
                <span className={cn("ml-auto truncate", "font-normal", "text-muted")}>
                  {avoidedSummary(levels, rows.map(levelOf))}
                </span>
              </>
            }
          >
            {rows.map((row) => (
              <AvoidanceLevelRow
                key={row.key}
                label={row.label}
                description={row.description}
                levels={levels}
                level={levelOf(row)}
                customized={customized(row)}
                onLevelChange={(level) => onRoadAvoidanceChange({ ...roadAvoidance, [row.key]: level })}
              />
            ))}
          </Disclosure>
        );
      })}
      {/* 負荷のタブと同じ形で、末尾に「標準に戻す」を置く（見出しの行は持たない）。 */}
      <Button
        usage={t("route.hardFilter.resetUsage")}
        variant="text"
        size="sm"
        className="self-end"
        disabled={standard}
        onClick={() => onRoadAvoidanceChange(STANDARD_ROAD_AVOIDANCE)}
      >
        {t("route.settings.reset")}
      </Button>
    </div>
  );
}

/** 行の名前。言葉の切れ目で折り返し、押すと説明の小窓を開く。段を既定から変えた行は太くする。 */
function RowName({ label, description, customized }: { label: string; description: string; customized: boolean }) {
  const t = useTranslations();
  return (
    <InfoPopover
      label={<GuideText text={label} />}
      labelClassName={cn("text-body", customized && "font-bold")}
      triggerAriaLabel={t("common.infoOf", { name: label })}
    >
      <GuideText text={description} />
    </InfoPopover>
  );
}

// 畳んだ見出しに、地図に塗る段を選んだ行の数を段ごとに出す（開かずに何を好み・避けているかが分かる）。
function avoidedSummary(levels: RoadAvoidanceView["levels"], rowLevels: readonly AvoidanceLevel[]): string {
  return levels
    .filter(isPainted)
    .map(({ key: level, name }) => ({ label: name, count: rowLevels.filter((rowLevel) => rowLevel === level).length }))
    .filter(({ count }) => count > 0)
    .map(({ label, count }) => translate("route.hardFilter.summaryItem", { label, count: String(count) }))
    .join(translate("common.listSeparator"));
}

function AvoidanceLevelRow({
  label,
  description,
  levels,
  level,
  customized,
  onLevelChange,
}: {
  label: string;
  description: string;
  levels: RoadAvoidanceView["levels"];
  level: AvoidanceLevel;
  customized: boolean;
  onLevelChange: (level: AvoidanceLevel) => void;
}) {
  // 左端の段が色を持てば、指定なしの段（長い目盛り。色の無い段）より左に好む側の段がある。
  const t = useTranslations();
  const prefers = levels[0]?.color != null;
  return (
    <LevelRow
      name={<RowName label={label} description={description} customized={customized} />}
      aria-label={t("route.hardFilter.scale", { label })}
      usage={t("route.hardFilter.scaleUsage", {
        wording: routeGenerateConfig.avoidance_multiplier_wording,
        prefers: String(prefers),
      })}
      levels={levels.map(scaleLevel)}
      value={level}
      onChange={onLevelChange}
    />
  );
}

/** 段を目盛りの段にする（目盛りと2段目に出す名前は段の名前）。 */
function scaleLevel({ key, name, color }: RoadAvoidanceView["levels"][number]): ScaleLevel<AvoidanceLevel> {
  return { key, label: name, color };
}
