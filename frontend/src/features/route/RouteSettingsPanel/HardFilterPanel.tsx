"use client";

import { useTranslations } from "next-intl";

import Disclosure, { DisclosureChevron } from "@/components/Disclosure/Disclosure";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import { Badge } from "@/components/ui/Badge/Badge";
import { Button } from "@/components/ui/Button/Button";
import { List } from "@/components/ui/List/List";
import {
  avoidanceLevelOf,
  avoidanceSections,
  STANDARD_ROAD_AVOIDANCE,
  type AvoidanceLevel,
  type AvoidanceRow,
} from "@/lib/roadAvoidance";
import LevelRow, { type ScaleLevel } from "./LevelRow";
import type { RoadAvoidanceOverride, RoadAvoidanceView } from "@/types/route";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";

// 「ルート設定」区分の「道路」タブ。道の区分の行ごとに、避け方の段を目盛りで選ぶ。行は画面の設定が配る見出しごとにまとめ、
// 選べない行（自転車が通れない道）は目盛りを並べず名前だけを並べる。行・見出し・段の名前と色は画面の設定が配る。

interface HardFilterPanelProps {
  /** 行（選べない行を含む）・段と、行をまとめる見出し（画面の設定が配る。届くまでは行も段も無い）。 */
  avoidance: RoadAvoidanceView;
  /** 選んだ段（選んでいない行は無い）。 */
  roadAvoidance: RoadAvoidanceOverride;
  onRoadAvoidanceChange: (next: RoadAvoidanceOverride) => void;
  /** 段を地図で見る口（地図の「避ける道」のタブを開く）。地図の無い所（管理画面のひな形の編集）では渡さず、口を出さない。 */
  onShowOnMap?: () => void;
}

export default function HardFilterPanel({
  avoidance,
  roadAvoidance,
  onRoadAvoidanceChange,
  onShowOnMap,
}: HardFilterPanelProps) {
  const t = useTranslations();
  const { levels } = avoidance;
  const levelOf = (row: AvoidanceRow) => avoidanceLevelOf(row, roadAvoidance);
  const sections = avoidanceSections(avoidance);
  const customized = (row: AvoidanceRow) => row.selectable && levelOf(row) !== row.default;
  const standard = !avoidance.rows.some(customized);
  return (
    <div className="flex flex-col">
      {/* 段は地図の「避ける道」のタブで地図に塗って見る。ここは段を選ぶだけで、先頭にそのタブへの口を置く。 */}
      {onShowOnMap !== undefined && (
        <Button
          usage={t("route.hardFilter.showOnMapUsage")}
          variant="text"
          size="sm"
          className="self-end"
          onClick={onShowOnMap}
        >
          {t("route.hardFilter.showOnMap")}
        </Button>
      )}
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
