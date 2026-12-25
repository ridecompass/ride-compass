"use client";

import { useTranslations } from "next-intl";
import { useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/Button/Button";
import { Dot } from "@/components/ui/Dot/Dot";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import { ChosenIcon } from "@/components/ui/icons/lucideIcons";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { cn } from "@/lib/cn";
import type { MapTheme } from "@/lib/mapTheme";
import { avoidanceSections, levelPaintOf, type AvoidanceLevel, type AvoidanceRow } from "@/lib/roadAvoidance";
import type { RoadAvoidanceView } from "@/types/route";

/** 道の名前を、地図の道路の層と同じ見出しごとに並べた表。道の地は今の避け方の色。 */
export default function RoadTable({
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
