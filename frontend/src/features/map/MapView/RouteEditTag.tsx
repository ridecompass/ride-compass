"use client";

import type { RefObject } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import * as maplibregl from "maplibre-gl";
import type { Map as MapLibreMap } from "maplibre-gl";

import { HardSpotMark } from "@/components/HardSpotMark/HardSpotMark";
import { Badge } from "@/components/ui/Badge/Badge";
import { Button } from "@/components/ui/Button/Button";
import type { RouteEditTag as Tag } from "@/lib/mapDisplay/routeEditLook";

import { useMapMarker } from "./useMapMarker";

const createTag = () => new maplibregl.Marker({ element: document.createElement("div"), pitchAlignment: "viewport" });

/** 地図に置いて押せるようにした、ルート編集の札1つ。 */
export function RouteEditTag({ mapRef, tag }: { mapRef: RefObject<MapLibreMap | null>; tag: Tag }) {
  const t = useTranslations("map.editTag");
  const element = useMapMarker(mapRef, tag.at, createTag);
  if (element === null) return null;
  const { text, kind, pressed, onPress } = tag;
  return createPortal(
    <Button
      variant="ghost"
      size="bare"
      className="border-0 hover:enabled:bg-transparent"
      aria-pressed={pressed}
      aria-label={text}
      usage={t(kind ? "spotUsage" : "nameUsage")}
      onClick={(event) => {
        // 札の押しを、下の地図を押した操作に数えない。
        event.stopPropagation();
        onPress();
      }}
    >
      {kind ? (
        <HardSpotMark kind={kind} size={24} pressed={pressed} />
      ) : (
        <Badge variant="mapTag" className={pressed ? undefined : "border-border-strong font-normal text-foreground"}>
          {text}
        </Badge>
      )}
    </Button>,
    element,
  );
}
