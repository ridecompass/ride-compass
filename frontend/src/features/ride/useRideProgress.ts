"use client";

import { useState } from "react";

import type { Coordinates, RouteCandidate } from "@/types/route";

import type { RideSession } from "./rideSession";
import { useRideSession } from "./useRideSession";
import { useRouteProgress, type RouteProgress } from "./useRouteProgress";

interface UseRideProgressInputs {
  /** 選んでいるルート（無ければnull）。走行モードの間、このルートの上の位置を当てる。 */
  route: RouteCandidate | null;
  riding: boolean;
  /** 休んでいるか（一時保存に載せる）。 */
  resting: boolean;
  /** 走行モードが受けた現在地と、その誤差（m）。 */
  position: Coordinates | null;
  accuracyM: number | null;
  /** 現在地が持つ進む向き（真北0・時計回りの度）。無ければnull。 */
  headingDeg: number | null;
  /** 開いたときに期限の内の保存があれば、1度だけ呼ぶ。 */
  onRestore: (session: RideSession) => void;
}

/**
 * 走行中のルートの上の現在地を当て、走行モードの間は選んだルートと当てた位置を端末に一時保存する。読み込み直して戻した
 * ルートを走っている間は、読み込み直す前に当てた位置から続く側を選ぶ（往復の帰り道で読み込み直しても行きの側に当てない）。
 * 候補の id は作り直すと別の候補に付くので、戻したルートは候補そのもので見分ける。
 */
export function useRideProgress({
  route,
  riding,
  resting,
  position,
  accuracyM,
  headingDeg,
  onRestore,
}: UseRideProgressInputs): RouteProgress {
  const [restored, setRestored] = useState<RideSession | null>(null);
  // 走行モードを止めたら、前に当てた位置は使い終えている（同じ候補で走り直すと、始点からになる）。
  const [wasRiding, setWasRiding] = useState(riding);
  if (riding !== wasRiding) {
    setWasRiding(riding);
    if (!riding) setRestored(null);
  }
  const startKm = restored !== null && route === restored.route ? restored.km : null;
  const progress = useRouteProgress(
    riding ? (route?.segments ?? null) : null,
    position,
    accuracyM,
    headingDeg,
    startKm,
  );
  useRideSession({
    route,
    riding,
    km: progress.km,
    resting,
    onRestore: (session) => {
      setRestored(session);
      onRestore(session);
    },
  });
  return progress;
}
