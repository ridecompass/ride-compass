"use client";

import { useTranslations } from "next-intl";

import { Button, ButtonLabel } from "@/components/ui/Button/Button";
import { RouteSpliceIcon } from "@/components/ui/icons/icons";
import { DownloadIcon, RideModeIcon } from "@/components/ui/icons/lucideIcons";
import { downloadGpx, MAX_GPX_TRACK_POINTS } from "@/features/route/gpxExport";
import type { SpliceSessionView } from "@/features/route/useSpliceSession";
import type { RouteCandidate } from "@/types/route";

interface RouteCandidateActionsProps {
  /** 操作の相手（「ルート結果」で選んでいる候補）。 */
  route: RouteCandidate;
  splice: Pick<SpliceSessionView, "canStart" | "start">;
  /** 地図で押した区間の選択を外す。 */
  onClearSegment: () => void;
  /** 「このルートで走る」を押した（その候補で走行モードを始める）。無ければボタンを出さない（もう走っている間）。 */
  onRide?: (routeId: string) => void;
}

/** 選んでいる候補1本への操作（走る・合成・GPX出力）。「ルート結果」の見出しの行に、全消去の手前に並べる。 */
export default function RouteCandidateActions({ route, splice, onClearSegment, onRide }: RouteCandidateActionsProps) {
  const t = useTranslations("route.candidate");
  return (
    <div className="flex items-center gap-1.5">
      {onRide && (
        <Button
          variant="primary"
          size="panelLabeled"
          onClick={() => onRide(route.id)}
          aria-label={t("ride")}
          usage={t("rideUsage")}
        >
          <RideModeIcon size={18} />
          <ButtonLabel>{t("rideLabel")}</ButtonLabel>
        </Button>
      )}
      {/* 合成（区間の乗り換え）の入口。乗り換える相手が無い（候補1件）間は出さない。 */}
      {splice.canStart && (
        <Button
          size="panelIcon"
          onClick={() => {
            splice.start(route.id);
            // 区間の詳細の置き場は編集面に置き換わるため、選択を外す（地図に印だけが残らない）。
            onClearSegment();
          }}
          aria-label={t("splice")}
          usage={t("spliceUsage")}
        >
          <RouteSpliceIcon size={18} />
        </Button>
      )}
      <Button
        size="panelIcon"
        onClick={() => downloadGpx(route)}
        aria-label={t("gpx")}
        usage={t("gpxUsage", { maxPoints: String(MAX_GPX_TRACK_POINTS) })}
      >
        <DownloadIcon size={18} />
      </Button>
    </div>
  );
}
