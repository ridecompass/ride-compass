"use client";

import { useTranslations } from "next-intl";

import { MoreMenuItem } from "@/components/MoreMenu/MoreMenu";
import { Button } from "@/components/ui/Button/Button";
import { RouteEditIcon } from "@/components/ui/icons/icons";
import { DownloadIcon, RideModeIcon } from "@/components/ui/icons/lucideIcons";
import { downloadGpx, MAX_GPX_TRACK_POINTS } from "@/features/route/gpxExport";
import type { RouteEditView } from "@/features/route/useRouteEdit";
import type { RouteCandidate } from "@/types/route";

interface EditRouteButtonProps {
  /** 操作の相手（「ルートの候補」で選んでいる候補）。 */
  route: RouteCandidate;
  edit: Pick<RouteEditView, "start" | "refusal">;
  /** 地図で押した区間の選択を外す。 */
  onClearSegment: () => void;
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

/** 選んでいる候補を「ルート編集」で開く。候補を見て直したくなる所なので、「走行開始」の隣に出す。始められない間は押せない。 */
export function EditRouteButton({ route, edit, onClearSegment }: EditRouteButtonProps) {
  const t = useTranslations("route");
  return (
    <Button
      size="lg"
      className="px-3"
      aria-label={t("edit.heading")}
      disabled={edit.refusal !== null}
      onClick={() => {
        edit.start(route.id);
        // 区間の詳細の置き場は編集面に置き換わるため、選択を外す（地図に印だけが残らない）。
        onClearSegment();
      }}
      usage={t("candidate.editUsage")}
    >
      <RouteEditIcon />
      {t("candidate.edit")}
    </Button>
  );
}

/** 選んでいる候補1本へのほかの操作を「その他」（`MoreMenu`）の項目として並べる（走る・編集するは見出しの行のボタン）。 */
export default function RouteCandidateActions({ route }: { route: RouteCandidate }) {
  const t = useTranslations("route.candidate");
  return (
    <MoreMenuItem
      onSelect={() => downloadGpx(route)}
      usage={t("gpxUsage", { maxPoints: String(MAX_GPX_TRACK_POINTS) })}
    >
      <DownloadIcon />
      {t("gpx")}
    </MoreMenuItem>
  );
}
