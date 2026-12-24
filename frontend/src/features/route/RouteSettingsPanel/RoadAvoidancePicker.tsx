"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/Tabs/Tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { avoidanceLevelOf, avoidanceSections, type AvoidanceLevel, type AvoidanceRow } from "@/lib/roadAvoidance";
import type { RoadAvoidanceOverride, RoadAvoidanceView } from "@/types/route";

interface RoadAvoidancePickerProps {
  avoidance: RoadAvoidanceView;
  roadAvoidance: RoadAvoidanceOverride;
  onRoadAvoidanceChange: (next: RoadAvoidanceOverride) => void;
}

/**
 * 地図の色を見ながら、道を1つ選んで避け方を替える（地図を広く残すよう、行を縦に並べない）。見出しをタブ、道を横に送る札、段を1行の
 * ボタンにする。選べない行は出さない。
 */
export default function RoadAvoidancePicker(props: RoadAvoidancePickerProps) {
  const t = useTranslations("route.roadsOnMap");
  const sections = avoidanceSections(props.avoidance)
    .map((section) => ({ ...section, rows: section.rows.filter((row) => row.selectable) }))
    .filter(({ rows }) => rows.length > 0);
  if (sections.length === 0) return null;
  return (
    <Tabs defaultValue={sections[0].key}>
      <TabsList className="[scrollbar-width:none]">
        {sections.map(({ key, label }) => (
          <TabsTrigger key={key} value={key} usage={t("sectionUsage")}>
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
      {sections.map(({ key, label, rows }) => (
        <TabsContent key={key} value={key} className="flex flex-col gap-2 pt-2">
          <SectionPicker {...props} label={label} rows={rows} />
        </TabsContent>
      ))}
    </Tabs>
  );
}

function SectionPicker({
  avoidance: { levels },
  roadAvoidance,
  onRoadAvoidanceChange,
  label,
  rows,
}: RoadAvoidancePickerProps & { label: string; rows: readonly AvoidanceRow[] }) {
  const t = useTranslations("route");
  const [chosenKey, setChosenKey] = useState(rows[0].key);
  const row = rows.find(({ key }) => key === chosenKey) ?? rows[0];
  // 色を持たない段（何も指定していない）は目立たない色。
  const colorOf = (level: AvoidanceLevel) => levels.find(({ key }) => key === level)?.color ?? "var(--color-muted)";
  return (
    <>
      <ToggleGroup
        variant="chips"
        className="flex-nowrap overflow-x-auto [scrollbar-width:none]"
        aria-label={label}
        usage={t("roadsOnMap.roadUsage")}
        value={row.key}
        onValueChange={setChosenKey}
      >
        {rows.map((option) => (
          <ToggleGroupItem key={option.key} value={option.key} className="flex-none">
            <span
              aria-hidden="true"
              className="size-2.5 flex-none rounded-full"
              style={{ background: colorOf(avoidanceLevelOf(option, roadAvoidance)) }}
            />
            {option.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <ToggleGroup
        variant="chips"
        className="grid auto-cols-fr grid-flow-col"
        aria-label={t("hardFilter.scale", { label: row.label })}
        usage={t("roadsOnMap.levelUsage")}
        value={avoidanceLevelOf(row, roadAvoidance)}
        onValueChange={(level) => onRoadAvoidanceChange({ ...roadAvoidance, [row.key]: level as AvoidanceLevel })}
      >
        {levels.map(({ key, name }) => (
          <ToggleGroupItem
            key={key}
            value={key}
            // 名前が1行でも2行でも、色の印と1行目の高さをそろえる。
            className="text-hint min-h-12 min-w-0 flex-col justify-start px-0.5 py-1.5 text-center whitespace-normal"
          >
            <span aria-hidden="true" className="h-1 w-5 flex-none rounded-full" style={{ background: colorOf(key) }} />
            {name}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </>
  );
}
