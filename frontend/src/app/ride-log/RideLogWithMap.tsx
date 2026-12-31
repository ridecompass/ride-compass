"use client";

import RideTrackMap from "@/features/map/RideTrackMap/RideTrackMap";
import RideLog from "@/features/ride/RideLog/RideLog";
import { rideAgainHref } from "@/features/route/useRideAgain";

/** 走行ログに、走った線を描く地図と、ルートを地図の画面で開く行き先を渡す。 */
export default function RideLogWithMap() {
  return <RideLog trackMap={(lines) => <RideTrackMap lines={lines} />} rideAgainHref={rideAgainHref} />;
}
