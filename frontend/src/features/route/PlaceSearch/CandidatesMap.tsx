"use client";

import * as maplibregl from "maplibre-gl";
import type { Map as MapLibreMap } from "maplibre-gl";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef } from "react";

import { createLocationMark } from "@/components/BaseMap/locationMark";
import StaticMap from "@/components/BaseMap/StaticMap";
import { CANDIDATE_NUMBER_CLASS } from "@/features/route/PlaceSearch/KnownPlaces";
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
  // ピンは地図を作るときに置くので、押したときに親が今渡している`onChoose`を読む（親が描くたびに地図を作り直さない）。
  const chooseRef = useRef(onChoose);
  useEffect(() => {
    chooseRef.current = onChoose;
  });
  const hereLatitude = here?.latitude;
  const hereLongitude = here?.longitude;
  const points = useMemo(() => {
    const placed: [number, number][] = candidates.map((candidate) => [candidate.longitude, candidate.latitude]);
    if (hereLatitude !== undefined && hereLongitude !== undefined) placed.push([hereLongitude, hereLatitude]);
    return [placed];
  }, [candidates, hereLatitude, hereLongitude]);

  function placeMarks(map: MapLibreMap) {
    if (hereLatitude !== undefined && hereLongitude !== undefined) {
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
        chooseRef.current(candidate);
      });
      new maplibregl.Marker({ element: pin, anchor: "center" })
        .setLngLat([candidate.longitude, candidate.latitude])
        .addTo(map);
    }
  }

  return (
    <StaticMap
      paths={points}
      startZoom={FIT_MAX_ZOOM}
      padding={FIT_PADDING_PX}
      maxZoom={FIT_MAX_ZOOM}
      className="h-64 flex-none"
      label={t("candidatesMap")}
      onCreate={placeMarks}
    />
  );
}
