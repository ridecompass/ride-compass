"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { MoreMenu, MoreMenuItem } from "@/components/MoreMenu/MoreMenu";
import { ConfirmDialog } from "@/components/ui/Dialog/Dialog";
import { ClearRoutesIcon } from "@/components/ui/icons/lucideIcons";
import RouteCandidateActions from "@/features/route/RouteCandidateActions/RouteCandidateActions";
import type { useRoutePlanner } from "@/features/route/useRoutePlanner";

interface RouteOutcomeHeaderActionsProps {
  planner: Pick<ReturnType<typeof useRoutePlanner>, "results" | "splice" | "clear">;
  /** 「このルートで走る」を押した。無ければボタンを出さない（もう走っている間）。 */
  onRide?: (routeId: string) => void;
}

/**
 * 「ルート結果」の見出しの操作。選んでいる候補1本への操作（走る・合成・GPX）の後に、候補すべてに効く全消去を「その他」の奥に並べる
 * （中身の中に置くと、狭い高さで候補の切り替えとグラフの場所を取る）。候補1本への操作は、編集の間は出さない（中身が編集面に
 * なり、相手の候補が選べない）。
 */
export default function RouteOutcomeHeaderActions({ planner, onRide }: RouteOutcomeHeaderActionsProps) {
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
      {!splice.panel && target ? (
        <RouteCandidateActions
          route={target}
          splice={splice}
          onClearSegment={() => results.selectSegment(null)}
          onRide={onRide}
        >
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
