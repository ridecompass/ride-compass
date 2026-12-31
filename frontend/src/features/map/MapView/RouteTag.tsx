"use client";

import type { RefObject } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import type { Map as MapLibreMap } from "maplibre-gl";

import { HardSpotMark } from "@/components/HardSpotMark/HardSpotMark";
import { Badge } from "@/components/ui/Badge/Badge";
import { Button } from "@/components/ui/Button/Button";
import type { RouteTag as Tag } from "@/lib/mapDisplay/routeEditLook";

import { createPressableTag, useMapMarker } from "./useMapMarker";

/** 地図に置いて押せるようにした、ルートの札1つ。 */
export function RouteTag({ mapRef, tag }: { mapRef: RefObject<MapLibreMap | null>; tag: Tag }) {
  const t = useTranslations();
  const element = useMapMarker(mapRef, tag.at, createPressableTag)?.getElement() ?? null;
  if (element === null) return null;
  const { text, spot, pressed, named, onPress } = tag;
  return createPortal(
    <Button
      variant="ghost"
      size="bare"
      className="border-0 hover:enabled:bg-transparent"
      aria-pressed={pressed}
      aria-label={text}
      usage={t(spot ? "route.spot.usage" : "map.routeTag.nameUsage")}
      onClick={(event) => {
        // 札の押しを、下の地図を押した操作に数えない。
        event.stopPropagation();
        onPress();
      }}
    >
      {spot ? (
        <>
          <HardSpotMark spot={spot} size={24} pressed={pressed} />
          {named && (
            <Badge variant="mapTag" className="absolute top-full left-1/2 mt-1 -translate-x-1/2">
              {text}
            </Badge>
          )}
        </>
      ) : (
        <Badge variant="mapTag" className={pressed ? undefined : "border-border-strong font-normal text-foreground"}>
          {text}
        </Badge>
      )}
    </Button>,
    element,
  );
}
