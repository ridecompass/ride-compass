"use client";

import { useTranslations } from "next-intl";

import Disclosure, { DisclosureChevron } from "@/components/Disclosure/Disclosure";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import { Badge } from "@/components/ui/Badge/Badge";
import { Button } from "@/components/ui/Button/Button";
import { Checkbox } from "@/components/ui/Checkbox/Checkbox";
import { ZoomToShowButton } from "@/components/ZoomToShowButton/ZoomToShowButton";
import { MAP_OVERLAY_GROUP_LABELS } from "@/lib/mapDisplay/overlayGroups";
import { Dot } from "@/components/ui/Dot/Dot";
import { List } from "@/components/ui/List/List";
import { MarkLegend, MarkLegendItem } from "@/components/ui/MarkLegend/MarkLegend";
import {
  avoidanceLevelOf,
  isPainted,
  STANDARD_ROAD_AVOIDANCE,
  type AvoidanceLevel,
  type AvoidanceRow,
  type RoadTabMap,
} from "@/lib/roadAvoidance";
import { cn } from "@/lib/cn";
import LevelRow, { type ScaleLevel } from "./LevelRow";
import type { RoadAvoidanceOverride, RoadAvoidanceView } from "@/types/route";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";

// 「ルート設定」区分の「道路」タブ。道の区分の行ごとに、避け方の段を目盛りで選ぶ。行は画面の設定が配る見出しごとにまとめ、
// 選べない行（自転車が通れない道）は目盛りを並べず名前だけを並べる。行・見出し・段の名前と色は画面の設定が配る。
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
  // 行を見出しごとにまとめる（並びは見出しの並び、その中は行の並び。行の無い見出しは出さない）。
  const sections = avoidance.sections
    .map((section) => ({ ...section, rows: avoidance.rows.filter((row) => row.heading === section.key) }))
    .filter(({ rows }) => rows.length > 0);
  const customized = (row: AvoidanceRow) => row.selectable && levelOf(row) !== row.default;
  const standard = !avoidance.rows.some(customized);
  const painted = levels.filter(isPainted);
  return (
    <div className="flex flex-col">
      {/* 「地図に表示」と段の凡例を1行に並べ、収まらない幅でだけ凡例を折り返す。凡例は段の色の点を並べ、名前は両端の段だけを
          見せて、読み上げには全部の段の名前を届ける。 */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-1">
        {roadTabMap !== undefined && (
          <label className="text-body flex items-center gap-2" data-usage={t("route.hardFilter.mapUsage")}>
            {/* 押せる四方の中に描いた四角を印の列に置く（四方の広さと印の列の幅の差の半分ずつ、両側へ出す）。 */}
            <span className="-mx-1.75 flex">
              {roadTabMap.notice ? (
                <ZoomToShowButton target={MAP_OVERLAY_GROUP_LABELS.road} onPress={roadTabMap.onZoomToMap} />
              ) : (
                <Checkbox
                  checked={roadTabMap.on}
                  onCheckedChange={roadTabMap.onChange}
                  aria-label={t("route.hardFilter.map")}
                />
              )}
            </span>
            {t("route.hardFilter.map")}
          </label>
        )}
        {/* 地図の色が段のどれかを、行と見出しに出る段の名前で見せる。 */}
        <MarkLegend role="group" aria-label={t("route.hardFilter.legend")}>
          {painted.map(({ key, name, color }, index) => (
            <MarkLegendItem key={key}>
              {index === 0 && <span>{name}</span>}
              <Dot tone="none" style={{ backgroundColor: color }} />
              {index > 0 && <span className={cn(index < painted.length - 1 && "sr-only")}>{name}</span>}
            </MarkLegendItem>
          ))}
        </MarkLegend>
      </div>
      {sections.map(({ key, label, rows }) => {
        const changed = rows.filter(customized).length;
        return (
          <Disclosure
            key={key}
            className="py-0.5 border-t border-border"
            triggerClassName="text-body group flex items-center gap-2 py-1 font-bold"
            bodyClassName="pb-1.5 pl-name"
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
              </>
            }
          >
            <List textRows={!rows.some((row) => row.selectable)}>
              {rows.map((row) =>
                row.selectable ? (
                  <li key={row.key}>
                    <AvoidanceLevelRow
                      label={row.label}
                      description={row.description}
                      zoomToShow={
                        row.detail && roadTabMap?.detailRowsNotice
                          ? { notice: roadTabMap.detailRowsNotice, onPress: roadTabMap.onZoomToDetailRows }
                          : null
                      }
                      levels={levels}
                      level={levelOf(row)}
                      onLevelChange={(level) => onRoadAvoidanceChange({ ...roadAvoidance, [row.key]: level })}
                    />
                  </li>
                ) : (
                  // 選べない行は、いつも既定の段で除くので、目盛りを並べず名前だけを置く。
                  <li key={row.key} className="flex min-h-6 items-center">
                    <RowName label={row.label} description={row.description} />
                  </li>
                ),
              )}
            </List>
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

/** 行の名前。言葉の切れ目で折り返し、押すと説明の小窓を開く。 */
function RowName({ label, description }: { label: string; description: string }) {
  const t = useTranslations();
  return (
    <InfoPopover
      label={<GuideText text={label} />}
      labelClassName="text-body"
      triggerAriaLabel={t("common.infoOf", { name: label })}
    >
      <GuideText text={description} />
    </InfoPopover>
  );
}

function AvoidanceLevelRow({
  label,
  description,
  zoomToShow,
  levels,
  level,
  onLevelChange,
}: {
  label: string;
  description: string;
  /** 今の拡大率では地図に色を付けない間だけある。名前の前に、押すと`onPress`で地図を拡大する拡大の印を出し、理由の文`notice`は
   * 目盛りの読み上げの説明にだけ渡す（目盛りは地図の色によらずルートに効くので、押せるままにする）。 */
  zoomToShow: { notice: string; onPress: () => void } | null;
  levels: RoadAvoidanceView["levels"];
  level: AvoidanceLevel;
  onLevelChange: (level: AvoidanceLevel) => void;
}) {
  // 左端の段が色を持てば、指定なしの段（長い目盛り。色の無い段）より左に好む側の段がある。
  const t = useTranslations();
  const prefers = levels[0]?.color != null;
  return (
    <LevelRow
      name={
        <>
          {zoomToShow && <ZoomToShowButton inline target={label} onPress={zoomToShow.onPress} />}
          <RowName label={label} description={description} />
        </>
      }
      aria-label={t("route.hardFilter.scale", { label })}
      aria-description={zoomToShow?.notice}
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
