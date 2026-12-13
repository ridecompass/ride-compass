"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import Disclosure, { DisclosureChevron } from "@/components/Disclosure/Disclosure";
import { Button } from "@/components/ui/Button/Button";
import { Checkbox } from "@/components/ui/Checkbox/Checkbox";
import { List } from "@/components/ui/List/List";
import { ZoomToShowButton } from "@/features/map/ZoomToShowButton/ZoomToShowButton";
import { cn } from "@/lib/cn";
import { LEGEND_SWATCH_RING_CLASS } from "@/lib/mapDisplay/legendFilter";
import type { MapTheme } from "@/lib/mapTheme";
import { avoidanceLevelOf, avoidanceSections, avoidsRoad, paintColorOf, paintsRow } from "@/lib/roadAvoidance";
import type { RoadAvoidanceOverride, RoadAvoidanceView } from "@/types/route";

// 「地図に表示する情報」の「避ける道」のタブ。道路タブの行を同じ見出しと並びで出し、行ごとに道路タブで選んだ段（名前と、地図に
// 塗る色）を見せ、チェックした行の道だけを段の色で地図に塗る。段はここでは変えず、末尾の口から道路タブを開く。

/** 「避ける道」のタブが読む値と操作。地図の見え方が持つ。 */
export interface AvoidedRoads {
  /** 行・段・見出し（画面の設定が配る）。 */
  avoidance: RoadAvoidanceView;
  /** 道路タブで選んだ段（選んでいない行は既定の段）。 */
  roadAvoidance: RoadAvoidanceOverride;
  /** 地図に塗る行の鍵（端末に覚える）。 */
  shownRows: readonly string[];
  /** 塗れる行を1つでも塗っているか（情報のボタンの件数に数える）。 */
  painted: boolean;
  onShownRowsChange: (rows: string[]) => void;
  /** 今の拡大率では道を塗れない理由（塗れればnull）。ある間は、チェックを拡大の印にする。 */
  notice: string | null;
  /** 道を塗れる拡大率まで地図を拡大する。 */
  onZoomToMap: () => void;
  /** ルート設定の道路タブを開く。 */
  onOpenRoadTab: () => void;
}

export default function AvoidedRoadsTab({
  avoidance,
  roadAvoidance,
  shownRows,
  onShownRowsChange,
  notice,
  onZoomToMap,
  onOpenRoadTab,
  mapTheme,
}: AvoidedRoads & { mapTheme: MapTheme }) {
  const t = useTranslations("map");
  // 初めは避ける段の行だけを並べ、末尾の開け閉めで避けない段の行も並べる（一覧を短くする）。塗っている行は、段を変えて避ける段
  // でなくなっても並べる（隠すと、地図を塗っている行を外せない）。
  const [allLevels, setAllLevels] = useState(false);
  const sections = avoidanceSections(avoidance)
    .map((section) => ({
      ...section,
      rows: section.rows.flatMap((row) => {
        const level = avoidance.levels.find(({ key }) => key === avoidanceLevelOf(row, roadAvoidance));
        if (!level) return [];
        const color = paintsRow(row, level) ? paintColorOf(level, mapTheme) : null;
        const listed =
          allLevels || avoidsRoad(avoidance.levels, level.key) || (color !== null && shownRows.includes(row.key));
        return listed ? [{ row, level, color }] : [];
      }),
    }))
    .filter(({ rows }) => rows.length > 0);
  const setShown = (keys: readonly string[], on: boolean) =>
    onShownRowsChange(on ? [...new Set([...shownRows, ...keys])] : shownRows.filter((key) => !keys.includes(key)));
  return (
    <div className="flex flex-col">
      {sections.map(({ key, label, rows }) => {
        const paintable = rows.flatMap(({ row, color }) => (color === null ? [] : [row.key]));
        const allShown = paintable.every((rowKey) => shownRows.includes(rowKey));
        return (
          <Disclosure
            key={key}
            className="py-0.5 border-t border-border first:border-t-0"
            headerClassName="flex items-center gap-1.5 [&>h3]:flex-1"
            triggerClassName="text-body group flex items-center gap-2 py-1 font-bold"
            bodyClassName="pb-1.5"
            usage={t("avoidedRoads.sectionUsage")}
            // 見出しのチェックは、見出しの塗れる行をまとめて入れ外しする（全部塗っていれば全部外し、ほかは全部入れる）。
            // 開閉のボタンの外に置き、見た目だけ見出しの左（行のチェックの列）へ寄せる。
            trailing={
              paintable.length === 0 ? (
                // 塗れる行の無い見出しも、チェックの幅を空けて見出しの名前を揃える。
                <span aria-hidden="true" className="order-first size-9 flex-none" />
              ) : (
                <span className="order-first flex" data-usage={t("avoidedRoads.rowUsage")}>
                  {notice ? (
                    <ZoomToShowButton target={label} onPress={onZoomToMap} />
                  ) : (
                    <Checkbox
                      checked={allShown}
                      onCheckedChange={() => setShown(paintable, !allShown)}
                      aria-label={t("legend.toggleAllOf", { heading: label })}
                    />
                  )}
                </span>
              )
            }
            summary={
              <>
                <span className="inline-flex w-mark flex-none justify-center">
                  <DisclosureChevron />
                </span>
                <span>{label}</span>
              </>
            }
          >
            <List textRows>
              {rows.map(({ row, level, color }) => (
                <li key={row.key}>
                  <label className="text-body flex items-center gap-1.5" data-usage={t("avoidedRoads.rowUsage")}>
                    {color === null ? (
                      // 塗らない行はチェックを持たず、名前の位置だけを揃える。
                      <span aria-hidden="true" className="size-9 flex-none" />
                    ) : notice ? (
                      <ZoomToShowButton target={row.label} onPress={onZoomToMap} />
                    ) : (
                      <Checkbox
                        checked={shownRows.includes(row.key)}
                        onCheckedChange={(on) => setShown([row.key], on === true)}
                        aria-label={row.label}
                      />
                    )}
                    <span
                      aria-hidden="true"
                      className={cn("inline-block h-1.5 w-4 flex-none rounded-sm", color && LEGEND_SWATCH_RING_CLASS)}
                      style={{ background: color ?? "transparent" }}
                    />
                    <span className="min-w-0 flex-1 wrap-anywhere">{row.label}</span>
                    <span className={cn("text-caption flex-none", color === null ? "text-muted" : "font-bold")}>
                      {level.name}
                    </span>
                  </label>
                </li>
              ))}
            </List>
          </Disclosure>
        );
      })}
      <div className="mt-1.5 flex flex-wrap justify-between gap-1 pt-1.5 border-t border-border">
        <Button
          variant="text"
          size="sm"
          aria-expanded={allLevels}
          onClick={() => setAllLevels((current) => !current)}
          usage={t("avoidedRoads.allLevelsUsage")}
        >
          {allLevels ? t("avoidedRoads.avoidedOnly") : t("avoidedRoads.allLevels")}
        </Button>
        <Button variant="text" size="sm" onClick={onOpenRoadTab} usage={t("avoidedRoads.openRoadTabUsage")}>
          {t("avoidedRoads.openRoadTab")}
        </Button>
      </div>
    </div>
  );
}
