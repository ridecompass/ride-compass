"use client";

import type { ReactNode, RefObject } from "react";
import { createPortal } from "react-dom";
import { Lock, Magnet } from "lucide-react";
import { useTranslations } from "next-intl";
import * as maplibregl from "maplibre-gl";
import type { Map as MapLibreMap } from "maplibre-gl";

import { Button } from "@/components/ui/Button/Button";
import palette from "@/types/generated/palette.json";
import type { Coordinates, RideBand } from "@/types/route";

import { useMapMarker } from "./useMapMarker";

function createTag() {
  const element = document.createElement("div");
  // 選んでいる札は、ほかの札より手前に出す。
  element.className = "has-aria-pressed:z-1";
  return new maplibregl.Marker({ element, pitchAlignment: "viewport" });
}

interface BandMarkTagProps {
  mapRef: RefObject<MapLibreMap | null>;
  at: Coordinates;
  /** 札の地の色。記号と番号は白で描く。 */
  color: string;
  icon: ReactNode;
  /** 札に添える番号。無ければ記号だけ。 */
  number?: number;
  name: string;
  usage: string;
  pressed: boolean;
  /** 押せない間は、押しもフォーカスも受けない。 */
  pressable: boolean;
  onPress: () => void;
}

/** 道指定で地図に置いたもの1つの札。押すとそれを選ぶ。 */
function BandMarkTag({ mapRef, at, color, icon, number, name, usage, pressed, pressable, onPress }: BandMarkTagProps) {
  const element = useMapMarker(mapRef, [at.longitude, at.latitude], createTag);
  if (element === null) return null;
  return createPortal(
    <Button
      variant="ghost"
      size="bare"
      className="gap-0.5 rounded-full border-2 border-white px-1.5 py-0.5 font-bold text-white shadow-float hover:enabled:bg-[unset] aria-pressed:ring-2 aria-pressed:ring-foreground [&_svg]:size-4"
      style={{ backgroundColor: color }}
      aria-pressed={pressed}
      inert={!pressable}
      aria-label={name}
      usage={usage}
      onClick={(event) => {
        // 札の押しを、下の地図を押した操作に数えない。
        event.stopPropagation();
        onPress();
      }}
    >
      {icon}
      {number}
    </Button>,
    element,
  );
}

interface BandMarkTagsProps {
  mapRef: RefObject<MapLibreMap | null>;
  bands: readonly RideBand[];
  /** 必ず通る道（通る順）。`number`は経由地の中の番号。 */
  roads: readonly { road: { id: number; line: readonly Coordinates[] }; number: number }[];
  selectedBand: number | null;
  selectedRoad: number | null;
  /** 札を押せるか。 */
  pressable: boolean;
  onBandPress: (index: number) => void;
  onRoadPress: (id: number) => void;
}

/** 必ず通る道の始まりの鍵と番号の札と、なるべく通る所の中ほどの磁石の札。 */
export function BandMarkTags({
  mapRef,
  bands,
  roads,
  selectedBand,
  selectedRoad,
  pressable,
  onBandPress,
  onRoadPress,
}: BandMarkTagsProps) {
  const t = useTranslations("map.band");
  return (
    <>
      {roads.map(({ road, number }) => (
        <BandMarkTag
          key={`road-${road.id}`}
          mapRef={mapRef}
          at={road.line[0]}
          color={palette.semantic.pin_waypoint}
          icon={<Lock />}
          number={number}
          name={t("road", { number: String(number) })}
          usage={t("roadUsage")}
          pressed={road.id === selectedRoad}
          pressable={pressable}
          onPress={() => onRoadPress(road.id)}
        />
      ))}
      {bands.map((band, index) => (
        <BandMarkTag
          // 帯は描いた順の番号でしか見分けられない（消すと後ろの帯の札が1つずつ詰まる）。
          key={`band-${index}`}
          mapRef={mapRef}
          at={band.path[Math.floor(band.path.length / 2)]}
          color={palette.semantic.ride_band_mark}
          icon={<Magnet />}
          name={t("magnet", { number: String(index + 1) })}
          usage={t("magnetUsage")}
          pressed={index === selectedBand}
          pressable={pressable}
          onPress={() => onBandPress(index)}
        />
      ))}
    </>
  );
}
