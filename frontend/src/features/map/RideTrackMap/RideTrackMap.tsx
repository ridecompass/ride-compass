"use client";

import { useTranslations } from "next-intl";

import StaticMap from "@/components/BaseMap/StaticMap";
import { applyScene } from "@/features/map/scene/applyToMap";
import { buildRideTrackScene } from "@/features/map/scene/buildScene";
import type { RideTrackLines } from "@/features/map/scene/groups/rideTrack";

/** 線の外に空ける幅（px）。線の端が地図の縁に付かないようにする。 */
const FIT_PADDING_PX = 24;
/** 範囲を収める前に地図を置く倍率。すぐに線の範囲へ寄せ直す。 */
const START_ZOOM = 12;

/** 走行ログで1件の走りの線を描く地図。線の範囲へ寄せて出す。線が変わったら地図を作り直す。 */
export default function RideTrackMap({ lines }: { lines: RideTrackLines }) {
  const t = useTranslations("map");
  return (
    <StaticMap
      paths={lines}
      startZoom={START_ZOOM}
      padding={FIT_PADDING_PX}
      className="h-72"
      label={t("rideTrack")}
      onCreate={(map) => applyScene(map, buildRideTrackScene(lines))}
    />
  );
}
