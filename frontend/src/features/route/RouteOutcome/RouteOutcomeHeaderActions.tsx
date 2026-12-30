"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { MoreMenu, MoreMenuItem } from "@/components/MoreMenu/MoreMenu";
import { ConfirmDialog } from "@/components/ui/Dialog/Dialog";
import { ClearRoutesIcon } from "@/components/ui/icons/lucideIcons";
import RouteCandidateActions from "@/features/route/RouteCandidateActions/RouteCandidateActions";
import type { RouteCandidate } from "@/types/route";

interface RouteOutcomeHeaderActionsProps {
  /** 選んでいる候補。 */
  route: RouteCandidate;
  onClear: () => void;
}

/**
 * 「ルートの候補」の見出しの右端の「その他」: 選んでいる候補のGPX出力と、候補の「クリア」を奥に並べる。「クリア」は、確認の窓で
 * 「クリア」を押したときだけ`onClear`を呼ぶ（消した候補は作り直すしかなく、気象が変われば同じ候補にならない）。
 */
export default function RouteOutcomeHeaderActions({ route, onClear }: RouteOutcomeHeaderActionsProps) {
  const t = useTranslations("route");
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <MoreMenu usage={t("candidate.moreUsage")}>
        <RouteCandidateActions route={route} />
        <MoreMenuItem
          aria-haspopup="dialog"
          afterClose
          onSelect={() => setConfirming(true)}
          usage={t("outcome.clearUsage")}
        >
          <ClearRoutesIcon />
          {t("outcome.clear")}
        </MoreMenuItem>
      </MoreMenu>
      <ConfirmDialog
        open={confirming}
        title={t("outcome.clearTitle")}
        confirmLabel={t("outcome.clearConfirm")}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          onClear();
        }}
      >
        {t("outcome.clearWarning")}
      </ConfirmDialog>
    </>
  );
}
