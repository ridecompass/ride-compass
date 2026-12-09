"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { MoreMenu, MoreMenuItem } from "@/components/MoreMenu/MoreMenu";
import { Button } from "@/components/ui/Button/Button";
import { RouteSpliceIcon } from "@/components/ui/icons/icons";
import { DownloadIcon, RideModeIcon } from "@/components/ui/icons/lucideIcons";
import { downloadGpx, MAX_GPX_TRACK_POINTS } from "@/features/route/gpxExport";
import type { SpliceSessionView } from "@/features/route/useSpliceSession";
import type { RouteCandidate } from "@/types/route";

interface RouteCandidateActionsProps {
  /** 操作の相手（「ルートの候補」で選んでいる候補）。 */
  route: RouteCandidate;
  splice: Pick<SpliceSessionView, "canStart" | "start">;
  /** 地図で押した区間の選択を外す。 */
  onClearSegment: () => void;
  /** 「その他」の中で、この候補への操作の後に並べる項目（候補すべてに効く操作）。 */
  children?: ReactNode;
}

/** 選んでいる候補で走る。主役の操作なので、選んだ候補の1行に出す。 */
export function RideRouteButton({ route, onRide }: { route: RouteCandidate; onRide: (routeId: string) => void }) {
  const t = useTranslations("route.candidate");
  return (
    <Button variant="primary" size="lg" onClick={() => onRide(route.id)} usage={t("rideUsage")}>
      <RideModeIcon />
      {t("ride")}
    </Button>
  );
}

/** 選んでいる候補1本へのほかの操作。合成・GPX出力を「その他」の奥に置く（走るのは`RideRouteButton`）。 */
export default function RouteCandidateActions({ route, splice, onClearSegment, children }: RouteCandidateActionsProps) {
  const t = useTranslations("route.candidate");
  return (
    <>
      {/* 合成（区間の乗り換え）の入口。乗り換える相手が無い（候補1件）間は出さない。 */}
      <MoreMenu usage={t("moreUsage")}>
        {splice.canStart && (
          <MoreMenuItem
            onSelect={() => {
              splice.start(route.id);
              // 区間の詳細の置き場は編集面に置き換わるため、選択を外す（地図に印だけが残らない）。
              onClearSegment();
            }}
            usage={t("spliceUsage")}
          >
            <RouteSpliceIcon />
            {t("splice")}
          </MoreMenuItem>
        )}
        <MoreMenuItem
          onSelect={() => downloadGpx(route)}
          usage={t("gpxUsage", { maxPoints: String(MAX_GPX_TRACK_POINTS) })}
        >
          <DownloadIcon />
          {t("gpx")}
        </MoreMenuItem>
        {children}
      </MoreMenu>
    </>
  );
}
