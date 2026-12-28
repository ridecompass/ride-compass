"use client";

import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import * as maplibregl from "maplibre-gl";
import type { Map as MapLibreMap } from "maplibre-gl";

import { PopupMarkNumber } from "@/components/MapPopup/MapPopupParts";
import { Badge } from "@/components/ui/Badge/Badge";
import { Button } from "@/components/ui/Button/Button";
import type { RouteEditTag } from "@/lib/mapDisplay/routeEditLook";

/** ルート編集の札`tags`を地図に置き、押せるようにする。返す中身は地図の部品が描く。 */
export function useRouteEditTags(mapRef: RefObject<MapLibreMap | null>, tags: readonly RouteEditTag[]): ReactNode {
  const t = useTranslations("map.editTag");
  const [placed, setPlaced] = useState<readonly { tag: RouteEditTag; marker: maplibregl.Marker }[]>([]);
  useEffect(() => {
    const map = mapRef.current;
    if (map === null || tags.length === 0) return;
    const shown = tags.map((tag) => ({
      tag,
      marker: new maplibregl.Marker({ element: document.createElement("div"), pitchAlignment: "viewport" })
        .setLngLat([...tag.at])
        .addTo(map),
    }));
    setPlaced(shown);
    return () => {
      for (const { marker } of shown) marker.remove();
      setPlaced([]);
    };
  }, [mapRef, tags]);
  return placed.map(({ tag: { key, text, pressed, onPress }, marker }) => {
    const numbered = typeof text === "number";
    return createPortal(
      <Button
        variant="ghost"
        size="bare"
        className="border-0 hover:enabled:bg-transparent"
        aria-pressed={pressed}
        aria-label={numbered ? t("number", { number: String(text) }) : undefined}
        usage={t(numbered ? "numberUsage" : "nameUsage")}
        onClick={(event) => {
          // 札の押しを、下の地図を押した操作に数えない。
          event.stopPropagation();
          onPress();
        }}
      >
        {numbered ? (
          <span className="flex rounded-full bg-background p-0.5">
            <PopupMarkNumber number={text} />
          </span>
        ) : (
          <Badge variant="mapTag" className={pressed ? undefined : "border-border-strong font-normal text-foreground"}>
            {text}
          </Badge>
        )}
      </Button>,
      marker.getElement(),
      key,
    );
  });
}
