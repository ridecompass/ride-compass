"use client";

import { Flag, MapPin } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { MapCtrlLabel, mapCtrlEdge } from "@/components/ui/Button/Button";
import { GoalFlagIcon, StartFlagIcon } from "@/components/ui/icons/icons";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { PEN_WIDTHS } from "@/features/map/MapView/useBandDrawing";
import { cn } from "@/lib/cn";

/** `px`の太さのペンで描く線の絵。 */
function PenLine({ px }: { px: number }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <line x1="3" y1="12" x2="21" y2="12" stroke="currentColor" strokeLinecap="round" strokeWidth={px / 7} />
    </svg>
  );
}

/** 地図に置けるもの。`start`・`end`は必ず通る道の端、`origin`・`destination`はルート編集で道を替える範囲の端。 */
const PLACES = {
  start: { name: "start", icon: <Flag /> },
  end: { name: "end", icon: <Flag /> },
  origin: { name: "start", icon: <StartFlagIcon /> },
  destination: { name: "end", icon: <GoalFlagIcon /> },
  waypoint: { name: "waypoint", icon: <MapPin /> },
} as const satisfies Record<string, { name: string; icon: ReactNode }>;

/** パレットに並べるもの: 地図に置けるものと、線を引けるなら太さの段。 */
export interface Palette {
  places: readonly (keyof typeof PLACES)[];
  widths: boolean;
  /** 今、入れているもの（置けるものか太さの段）。何も入れていなければ空。 */
  value: string;
  /** 数の上限に達して、足せないもの。 */
  full: readonly ("waypoint" | "widths")[];
  /** 入れているものをもう一度押すと外せるか（空文字で知らせる）。 */
  deselectable: boolean;
}

/** 今、地図に置けるもの・引けるものだけを並べ、入れているものを示すパレット。 */
export function PlacingPalette({
  places,
  widths,
  value,
  full,
  deselectable,
  onChoose,
}: Palette & { onChoose: (value: string) => void }) {
  const t = useTranslations("map.band");
  const cell = (key: string, icon: ReactNode, name: string, usage: string, disabled: boolean) => (
    <ToggleGroupItem
      key={key}
      value={key}
      usage={usage}
      disabled={disabled}
      className="h-11.5 w-(--map-ctrl-column-width) touch-none flex-col gap-0.5 rounded-none bg-surface text-foreground hover:bg-surface-2 data-[state=on]:bg-accent-bg data-[state=on]:text-accent-text [&_svg]:size-5"
    >
      {icon}
      <MapCtrlLabel>{name}</MapCtrlLabel>
    </ToggleGroupItem>
  );
  return (
    <ToggleGroup
      variant="bare"
      value={value}
      onValueChange={onChoose}
      deselectable={deselectable}
      aria-label={t("palette")}
      usage={t("paletteUsage")}
      className={cn("pointer-events-auto flex-col gap-px overflow-hidden rounded-sm bg-border", mapCtrlEdge)}
    >
      {places.map((key) => {
        const { name, icon } = PLACES[key];
        return cell(key, icon, t(name), t(`${name}Usage`), key === "waypoint" && full.includes("waypoint"));
      })}
      {widths &&
        PEN_WIDTHS.map(({ key, px }) =>
          cell(key, <PenLine px={px} />, t(`widthLevel.${key}`), t("widthUsage"), full.includes("widths")),
        )}
    </ToggleGroup>
  );
}
