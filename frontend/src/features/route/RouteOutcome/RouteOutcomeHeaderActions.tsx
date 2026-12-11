"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { MoreMenu } from "@/components/MoreMenu/MoreMenu";
import { Button } from "@/components/ui/Button/Button";
import { ConfirmDialog } from "@/components/ui/Dialog/Dialog";
import { ClearRoutesIcon } from "@/components/ui/icons/lucideIcons";
import RouteCandidateActions from "@/features/route/RouteCandidateActions/RouteCandidateActions";
import { CandidateFiguresInfo } from "@/features/route/RouteOutcome/CandidateFigureNotes";
import type { useRoutePlanner } from "@/features/route/useRoutePlanner";

interface RouteOutcomeHeaderActionsProps {
  planner: Pick<ReturnType<typeof useRoutePlanner>, "results" | "splice">;
}

/**
 * 「ルートの候補」の見出しの右。数字の見方の ⓘ の後に、選んでいる候補1本への操作（合成・GPX）を「その他」の奥に並べる。
 * 候補1本への操作は、編集の間は出さない（中身が編集面になり、相手の候補が選べない）。
 */
export default function RouteOutcomeHeaderActions({ planner }: RouteOutcomeHeaderActionsProps) {
  const t = useTranslations("route");
  const { results, splice } = planner;
  const target = splice.panel ? null : results.shownCandidate;
  return (
    <>
      <CandidateFiguresInfo />
      {target && (
        <MoreMenu usage={t("candidate.moreUsage")}>
          <RouteCandidateActions route={target} splice={splice} onClearSegment={() => results.selectSegment(null)} />
        </MoreMenu>
      )}
    </>
  );
}

/**
 * 「クリア」: 確認の窓で「クリア」を押したときだけ`onClear`を呼ぶ（消した候補は作り直すしかなく、気象が変われば同じ候補にならない）。
 */
export function ClearRoutesButton({ onClear }: { onClear: () => void }) {
  const t = useTranslations("route.outcome");
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <Button
        variant="text"
        size="sm"
        aria-haspopup="dialog"
        usage={t("clearUsage")}
        onClick={() => setConfirming(true)}
      >
        <ClearRoutesIcon />
        {t("clear")}
      </Button>
      <ConfirmDialog
        open={confirming}
        title={t("clearTitle")}
        confirmLabel={t("clearConfirm")}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          onClear();
        }}
      >
        {t("clearWarning")}
      </ConfirmDialog>
    </>
  );
}
