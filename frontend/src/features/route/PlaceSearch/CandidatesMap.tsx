"use client";

import * as maplibregl from "maplibre-gl";
import { useTranslations } from "next-intl";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { createBaseMap } from "@/features/map/baseMap";
import { isStyleReady } from "@/features/map/layers/mapStyleOps";
import { MapLoadingBadge } from "@/features/map/MapView/MapLoadStatus";
import { createLocationMark } from "@/features/map/MapView/useRideFollow";
import { CANDIDATE_NUMBER_CLASS } from "@/features/route/PlaceSearch/KnownPlaces";
import { computePathBounds } from "@/lib/routeFit";
import { cn } from "@/lib/cn";
import type { Coordinates, PlaceCandidate } from "@/types/route";

/** ピンの外に空ける幅（px）。端のピンが地図の縁で切れないようにする。 */
const FIT_PADDING_PX = 32;
/** 候補が1つだけ・近くに固まっているときに寄りすぎない倍率の上限。 */
const FIT_MAX_ZOOM = 15;

interface CandidatesMapProps {
  candidates: readonly PlaceCandidate[];
  /** 現在地（取れていなければ null で、印を出さない）。 */
  here: Coordinates | null;
  onChoose: (candidate: PlaceCandidate) => void;
}

/**
 * 地点の検索結果を番号のピンで並べた地図（現在地も印で出す）。候補と現在地が全部入る範囲へ寄せ、ピンを押すとその候補を選ぶ。
 * 候補か現在地が変わったら地図を作り直す。
 */
export default function CandidatesMap({ candidates, here, onChoose }: CandidatesMapProps) {
  const t = useTranslations("route.search");
  const containerRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  // 親が描くたびに作り直す`onChoose`で、地図を作り直さない。
  const choose = useEffectEvent((candidate: PlaceCandidate) => onChoose(candidate));
  const hereLatitude = here?.latitude;
  const hereLongitude = here?.longitude;

  useEffect(() => {
    const first = candidates[0];
    if (!containerRef.current || first === undefined) return;
    setLoading(true);
    const map = createBaseMap({
      container: containerRef.current,
      center: [first.longitude, first.latitude],
      zoom: FIT_MAX_ZOOM,
    });
    map.once("load", () => setLoading(false));
    // 描ける前の失敗はスタイルが取れていない（`load`が来ない）ので、札を外して輪を回し続けない。
    map.on("error", () => {
      if (!isStyleReady(map)) setLoading(false);
    });
    const points: [number, number][] = candidates.map((candidate) => [candidate.longitude, candidate.latitude]);
    if (hereLatitude !== undefined && hereLongitude !== undefined) {
      points.push([hereLongitude, hereLatitude]);
      new maplibregl.Marker({ element: createLocationMark() }).setLngLat([hereLongitude, hereLatitude]).addTo(map);
    }
    // 1番が上に重なるよう、後ろの番号から置く（後に置いた印が上に描かれる）。
    for (const [index, candidate] of [...candidates.entries()].reverse()) {
      const pin = document.createElement("button");
      pin.type = "button";
      pin.className = cn(CANDIDATE_NUMBER_CLASS, "size-7 cursor-pointer border-2 border-white text-hint shadow-float");
      pin.textContent = String(index + 1);
      pin.setAttribute("aria-label", t("pin", { number: String(index + 1), name: candidate.name }));
      pin.addEventListener("click", (event) => {
        event.stopPropagation();
        choose(candidate);
      });
      new maplibregl.Marker({ element: pin, anchor: "center" })
        .setLngLat([candidate.longitude, candidate.latitude])
        .addTo(map);
    }
    const bounds = computePathBounds([points]);
    if (bounds !== null) map.fitBounds(bounds, { padding: FIT_PADDING_PX, maxZoom: FIT_MAX_ZOOM, animate: false });
    return () => map.remove();
  }, [candidates, hereLatitude, hereLongitude, t]);

  return (
    <div className={cn("relative h-64 w-full flex-none overflow-hidden", "rounded-sm border border-border")}>
      <div ref={containerRef} className="size-full" aria-label={t("candidatesMap")} role="region" />
      {loading && <MapLoadingBadge />}
    </div>
  );
}
