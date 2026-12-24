"use client";

import type { ReactNode, Ref } from "react";
import { useTranslations } from "next-intl";
import { CloseButton } from "@/components/ui/Button/Button";
import { DialogRoot, ScreenDialogContent } from "@/components/ui/Dialog/Dialog";
import { SplitRow } from "@/components/ui/SplitRow/SplitRow";
import { textVariants } from "@/components/ui/Text/Text";
import RouteProfilePicker from "@/features/route/RouteProfilePicker/RouteProfilePicker";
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

/**
 * スマホで「避け方の色で表示」を押し、窓を閉じて地図の下の板に道路の避け方だけを出した間の、板の頭の1行。詳細設定の窓と同じ形で、
 * 左に題、右に閉じる印を置く。閉じると詳細設定の窓へ戻る。
 */
export function RoadsOnMapHeader({
  headingRef,
  onClose,
}: {
  headingRef: Ref<HTMLHeadingElement>;
  onClose: () => void;
}) {
  const t = useTranslations();
  return (
    <SplitRow
      start={
        <h3 ref={headingRef} tabIndex={-1} className={cn(textVariants({ variant: "heading" }), "m-0")}>
          {t("route.roadsOnMap.title")}
        </h3>
      }
      end={
        <CloseButton
          usage={t("route.roadsOnMap.closeUsage", { details: t("route.routeForm.details") })}
          aria-label={t("common.close")}
          onClick={onClose}
        />
      }
    />
  );
}
