"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { MoreMenu, MoreMenuItem } from "@/components/MoreMenu/MoreMenu";
import { ConfirmDialog } from "@/components/ui/Dialog/Dialog";
import { ClearRoutesIcon } from "@/components/ui/icons/lucideIcons";
import RouteCandidateActions from "@/features/route/RouteCandidateActions/RouteCandidateActions";
import { CandidateFiguresInfo } from "@/features/route/RouteOutcome/CandidateFigureNotes";
import type { useRoutePlanner } from "@/features/route/useRoutePlanner";

interface RouteOutcomeHeaderActionsProps {
  planner: Pick<ReturnType<typeof useRoutePlanner>, "results" | "splice" | "clear">;
}

/**
 * 「ルートの候補」の見出しの右。数字の見方の ⓘ の後に、選んでいる候補1本への操作（合成・GPX）と、候補すべてに効く全消去を
 * 「その他」の奥に並べる。候補1本への操作は、編集の間は出さない（中身が編集面になり、相手の候補が選べない）。
 */
export default function RouteOutcomeHeaderActions({ planner }: RouteOutcomeHeaderActionsProps) {
  const t = useTranslations("route");
  const { results, splice } = planner;
  // 「候補をすべて削除」を押したか。確認の窓で「削除」を押すまで消さない。
  const [confirmingClear, setConfirmingClear] = useState(false);
  const target = splice.panel ? null : results.shownCandidate;
  return (
    <>
      <CandidateFiguresInfo />
      <MoreMenu usage={t(target ? "candidate.moreUsage" : "outcome.moreUsage")}>
        {target && (
          <RouteCandidateActions route={target} splice={splice} onClearSegment={() => results.selectSegment(null)} />
        )}
        <MoreMenuItem
          afterClose
          onSelect={() => setConfirmingClear(true)}
          aria-haspopup="dialog"
          usage={t("outcome.clearUsage")}
        >
          <ClearRoutesIcon />
          {t("outcome.clear")}
        </MoreMenuItem>
      </MoreMenu>
      <ConfirmDialog
        open={confirmingClear}
        title={t("outcome.clearTitle")}
        confirmLabel={t("outcome.clearConfirm")}
        onCancel={() => setConfirmingClear(false)}
        onConfirm={() => {
          setConfirmingClear(false);
          planner.clear();
        }}
      >
        {t("outcome.clearWarning")}
      </ConfirmDialog>
    </>
  );
}
