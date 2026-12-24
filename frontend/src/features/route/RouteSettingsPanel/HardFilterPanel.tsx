"use client";

import { useTranslations } from "next-intl";
import type { Ref } from "react";

import Disclosure, { DisclosureChevron } from "@/components/Disclosure/Disclosure";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import { Badge } from "@/components/ui/Badge/Badge";
import { Button } from "@/components/ui/Button/Button";
import { Toggle } from "@/components/ui/Toggle/Toggle";
import { ListedIcon, OverviewMapIcon } from "@/components/ui/icons/lucideIcons";
import { List } from "@/components/ui/List/List";
import { MAP_OVERLAY_GROUP_LABELS } from "@/lib/mapDisplay/overlayGroups";
import { groupRuns } from "@/lib/groupRuns";
import {
  avoidanceLevelOf,
  avoidanceSections,
  STANDARD_ROAD_AVOIDANCE,
  type AvoidanceLevel,
  type AvoidanceRow,
} from "@/lib/roadAvoidance";
import DetailsGroupHeader from "./DetailsGroupHeader";
import LevelRow, { type ScaleLevel } from "./LevelRow";
import type { RoadAvoidanceOverride, RoadAvoidanceView } from "@/types/route";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";

// 詳細設定の「道路」のまとまり。道の区分の行ごとに、避け方の段を目盛りで選ぶ。行は画面の設定が配る見出しごとにまとめ、
// 見出しの中は行の小見出しで分け、選べない行（自転車が通れない道）は目盛りを並べず名前だけを並べる。行・見出し・小見出し・段の名前と
// 色は画面の設定が配る。

/** 避け方を地図の道の色で表示する切り替え。 */
export interface OnMapToggle {
  pressed: boolean;
  onPressedChange: (pressed: boolean) => void;
}

interface HardFilterPanelProps {
  /** 見出しの行（名前・地図に表示する切り替え・「標準に戻す」）を出さず、行だけを並べる（名前は呼ぶ側が見せる）。 */
  rowsOnly?: boolean;
  /** 見出しの要素（呼ぶ側が見出しへフォーカスを移して、まとまりを見せる）。 */
  headingRef?: Ref<HTMLHeadingElement>;
  /** 行（選べない行を含む）・避け方と、行をまとめる見出し（画面の設定が配る。届くまでは行も避け方も無い）。 */
  avoidance: RoadAvoidanceView;
  /** 選んだ避け方（選んでいない行は無い）。 */
  roadAvoidance: RoadAvoidanceOverride;
  onRoadAvoidanceChange: (next: RoadAvoidanceOverride) => void;
  /** 避け方を地図の道の色で表示するか。地図の無い所（管理画面のひな形の編集）では渡さず、切り替えを出さない。 */
  onMap?: OnMapToggle;
}

export default function HardFilterPanel({
  rowsOnly = false,
  headingRef,
  avoidance,
  roadAvoidance,
  onRoadAvoidanceChange,
  onMap,
}: HardFilterPanelProps) {
  const t = useTranslations();
  const { levels } = avoidance;
  const levelOf = (row: AvoidanceRow) => avoidanceLevelOf(row, roadAvoidance);
  const sections = avoidanceSections(avoidance);
  const customized = (row: AvoidanceRow) => row.selectable && levelOf(row) !== row.default;
  const standard = !avoidance.rows.some(customized);
  return (
    <div className="flex flex-col gap-1">
      {/* 避け方は地図の道の色で見る。ここは避け方を選ぶだけで、見出しの行に地図に表示する切り替えと「標準に戻す」を置く。 */}
      {!rowsOnly && (
        <DetailsGroupHeader
          title={MAP_OVERLAY_GROUP_LABELS.road}
          headingRef={headingRef}
          actions={
            <>
              {onMap !== undefined && (
                <Toggle
                  usage={t("route.hardFilter.showOnMapUsage", { details: t("route.routeForm.details") })}
                  variant="text"
                  pressed={onMap.pressed}
                  onClick={() => onMap.onPressedChange(!onMap.pressed)}
                >
                  {/* 押している間は、印を地図から目へ、文字を「避け方の色で表示中」へ替える（色だけで伝えない）。 */}
                  {onMap.pressed ? <ListedIcon /> : <OverviewMapIcon />}
                  {t(onMap.pressed ? "route.hardFilter.showingOnMap" : "route.hardFilter.showOnMap")}
                </Toggle>
              )}
              <Button
                usage={t("route.hardFilter.resetUsage")}
                variant="text"
                size="sm"
                disabled={standard}
                onClick={() => onRoadAvoidanceChange(STANDARD_ROAD_AVOIDANCE)}
              >
                {t("route.settings.reset")}
              </Button>
            </>
          }
        />
      )}
      <List>
        {sections.map(({ key, label, rows }) => {
          const changed = rows.filter(customized).length;
          return (
            <li key={key}>
              <Disclosure
                triggerClassName="text-body group flex items-center gap-2 font-bold"
                bodyClassName="pb-1 pl-name"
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
                {groupRuns(rows, (row) => row.group).map((run, index) => (
                  <section key={`${index}:${run.group}`}>
                    {run.group !== null && <h4 className="text-caption pt-1 font-bold text-muted">{run.group}</h4>}
                    <List textRows={!run.items.some((row) => row.selectable)}>
                      {run.items.map((row) =>
                        row.selectable ? (
                          <li key={row.key}>
                            <AvoidanceLevelRow
                              label={row.label}
                              description={row.description}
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
                  </section>
                ))}
              </Disclosure>
            </li>
          );
        })}
      </List>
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
  levels,
  level,
  onLevelChange,
}: {
  label: string;
  description: string;
  levels: RoadAvoidanceView["levels"];
  level: AvoidanceLevel;
  onLevelChange: (level: AvoidanceLevel) => void;
}) {
  // 左端の段が色を持てば、指定なしの段（長い目盛り。色の無い段）より左に好む側の段がある。
  const t = useTranslations();
  const prefers = levels[0]?.color != null;
  return (
    <LevelRow
      name={<RowName label={label} description={description} />}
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
