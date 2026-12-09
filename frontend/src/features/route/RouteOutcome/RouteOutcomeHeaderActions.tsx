"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { MoreMenu, MoreMenuItem } from "@/components/MoreMenu/MoreMenu";
import { ConfirmDialog } from "@/components/ui/Dialog/Dialog";
import { ClearRoutesIcon } from "@/components/ui/icons/lucideIcons";
import { tone, typeRole } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";
import RouteCandidateActions from "@/features/route/RouteCandidateActions/RouteCandidateActions";
import { CandidateFiguresInfo } from "@/features/route/RouteOutcome/CandidateFigureNotes";
import type { useRoutePlanner } from "@/features/route/useRoutePlanner";

interface RouteOutcomeHeaderActionsProps {
  planner: Pick<ReturnType<typeof useRoutePlanner>, "results" | "splice" | "clear">;
}

/**
 * 「ルート結果」の見出しの右。候補の件数と数字の見方の後に、選んでいる候補1本への操作（合成・GPX）と、候補すべてに効く全消去を
 * 「その他」の奥に並べる。候補1本への操作は、編集の間は出さない（中身が編集面になり、相手の候補が選べない）。
 */
export default function RouteOutcomeHeaderActions({ planner }: RouteOutcomeHeaderActionsProps) {
  const t = useTranslations("route.outcome");
  const { results, splice } = planner;
  // 「候補を全消去」を押したか。確認の窓で「消す」を押すまで消さない。
  const [confirmingClear, setConfirmingClear] = useState(false);
  const target = results.selectedCandidate ?? results.routes[0];
  const clearItem = (
    <MoreMenuItem afterClose onSelect={() => setConfirmingClear(true)} aria-haspopup="dialog" usage={t("clearUsage")}>
      <ClearRoutesIcon />
      {t("clear")}
    </MoreMenuItem>
  );
  return (
    <>
      <span className={cn(typeRole.hint, tone.muted, "inline-flex items-center gap-0.5 whitespace-nowrap")}>
        {t("count", { count: String(results.routes.length) })}
        <CandidateFiguresInfo />
      </span>
      {!splice.panel && target ? (
        <RouteCandidateActions route={target} splice={splice} onClearSegment={() => results.selectSegment(null)}>
          {clearItem}
        </RouteCandidateActions>
      ) : (
        <MoreMenu usage={t("moreUsage")}>{clearItem}</MoreMenu>
      )}
      <ConfirmDialog
        open={confirmingClear}
        title={t("clearTitle")}
        confirmLabel={t("clearConfirm")}
        onCancel={() => setConfirmingClear(false)}
        onConfirm={() => {
          setConfirmingClear(false);
          planner.clear();
        }}
      >
        {t("clearWarning")}
      </ConfirmDialog>
    </>
  );
}
