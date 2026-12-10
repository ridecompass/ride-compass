"use client";

import type { Map as MapLibreMap } from "maplibre-gl";
import type { Position } from "geojson";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { createBaseMap } from "@/components/BaseMap/baseMap";
import { MapLoadingBadge } from "@/components/BaseMap/MapLoadingBadge";
import { cn } from "@/lib/cn";
import { computePathBounds } from "@/lib/routeFit";

interface StaticMapProps {
  /** 地図に全部入れる線（[経度, 緯度] の並び）。変わったら地図を作り直すので、呼ぶ側は中身が変わるときだけ作り直す。 */
  paths: readonly (readonly Position[])[];
  /** 範囲へ寄せる前に地図を置く倍率。 */
  startZoom: number;
  /** 範囲の外に空ける幅（px）。 */
  padding: number;
  /** 範囲へ寄せるときの倍率の上限。 */
  maxZoom?: number;
  /** 地図の枠の高さ等。 */
  className: string;
  label: string;
  /** 作った地図へ載せるもの（線・印）。 */
  onCreate: (map: MapLibreMap) => void;
}

/** 線の範囲へ寄せて出す、基礎地図の小さな地図。基礎地図が描けるまで読み込み中の札を出し、線が変わったら地図を作り直す。 */
export default function StaticMap({ paths, startZoom, padding, maxZoom, className, label, onCreate }: StaticMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  // 親が描くたびに作り直す`onCreate`で、地図を作り直さない。
  const create = useEffectEvent((map: MapLibreMap) => onCreate(map));

  useEffect(() => {
    const first = paths.find((path) => path.length > 0)?.[0];
    if (!containerRef.current || first === undefined) return;
    setLoading(true);
    const map = createBaseMap({ container: containerRef.current, center: [first[0], first[1]], zoom: startZoom });
    // 描ける前の失敗はスタイルが取れていない（`load`が来ない）ので、札を外して輪を回し続けない。描けた後の失敗は札をもう外している。
    map.once("load", () => setLoading(false));
    map.on("error", () => setLoading(false));
    create(map);
    const bounds = computePathBounds(paths);
    // maplibre は渡した欄を既定へ重ねるので、`maxZoom: undefined`を置くと上限が消えて寄せ先が NaN になる。
    if (bounds !== null) {
      map.fitBounds(bounds, { padding, animate: false, ...(maxZoom === undefined ? {} : { maxZoom }) });
    }
    return () => map.remove();
  }, [paths, startZoom, padding, maxZoom]);

  return (
    <div className={cn("relative w-full overflow-hidden rounded-sm border border-border", className)}>
      <div ref={containerRef} className="size-full" aria-label={label} role="region" />
      {loading && <MapLoadingBadge />}
    </div>
  );
}
