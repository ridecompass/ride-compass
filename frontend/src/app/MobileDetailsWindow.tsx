"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button, CloseButton } from "@/components/ui/Button/Button";
import { cardVariants } from "@/components/ui/Card/Card";
import { DialogRoot, ScreenDialogContent } from "@/components/ui/Dialog/Dialog";
import { SplitRow } from "@/components/ui/SplitRow/SplitRow";
import { textVariants } from "@/components/ui/Text/Text";
import RouteProfilePicker from "@/features/route/RouteProfilePicker/RouteProfilePicker";
import { MAP_OVERLAY_GROUP_LABELS } from "@/lib/mapDisplay/overlayGroups";
import { cn } from "@/lib/cn";
import type { RoutePanelsProps } from "./RoutePanels";

/**
 * スマホの詳細設定の窓（画面いっぱいに開き、条件の板に重ねる）。頭の1行に題・プリセット・閉じる印を置き、その下を送れる中身にする。
 * 閉じると、条件の板が開いたときの段のまま見える。
 */
export function MobileDetailsWindow({
  conditions,
  onClose,
  children,
}: Pick<RoutePanelsProps, "conditions"> & { onClose: () => void; children: ReactNode }) {
  const t = useTranslations();
  const title = t("route.routeForm.details");
  return (
    <DialogRoot
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <ScreenDialogContent title={title}>
        <SplitRow
          className="flex-none border-b border-border py-1 pr-2 pl-4"
          // 読み上げは窓の名前（器の見出し）が言うので、見える題は読み上げから外す（同じ題を2度読ませない）。
          start={
            <p aria-hidden="true" className={cn(textVariants({ variant: "heading" }), "m-0")}>
              {title}
            </p>
          }
          end={
            <>
              <RouteProfilePicker conditions={conditions} />
              <CloseButton
                usage={t("route.detailsWindow.closeUsage", { details: title })}
                aria-label={t("common.close")}
                onClick={onClose}
              />
            </>
          }
        />
        <div className="min-h-0 flex-auto overflow-y-auto px-4 pt-2 pb-4">{children}</div>
      </ScreenDialogContent>
    </DialogRoot>
  );
}

/** 詳細設定の窓から「地図に表示」で地図へ出た間の、地図の上の札。何を塗っているかを示し、窓を開き直す口と、塗るのをやめる印を置く。 */
export function RoadsOnMapNotice({ onOpen, onStop }: { onOpen: () => void; onStop: () => void }) {
  const t = useTranslations();
  const details = t("route.routeForm.details");
  const showing = t("route.detailsWindow.roadsShowing", { road: MAP_OVERLAY_GROUP_LABELS.road });
  return (
    <div
      role="group"
      aria-label={showing}
      className={cn(
        cardVariants({ variant: "float" }),
        "text-body pointer-events-auto flex max-w-[calc(100cqw-1.5rem-var(--map-ctrl-margin)-var(--map-ctrl-column-width))] items-center gap-2 rounded-lg py-1 pr-1 pl-3",
      )}
    >
      {/* 札は中身の幅にし、右の列の手前までに入らない狭い画面では、名前を折り返して札に収める。 */}
      <span className="min-w-0 font-bold">{showing}</span>
      <Button
        variant="text"
        size="sm"
        usage={t("route.detailsWindow.openUsage", { details, road: MAP_OVERLAY_GROUP_LABELS.road })}
        onClick={onOpen}
      >
        {t("route.detailsWindow.open", { details })}
      </Button>
      <CloseButton usage={t("route.detailsWindow.stopUsage")} aria-label={t("common.close")} onClick={onStop} />
    </div>
  );
}
