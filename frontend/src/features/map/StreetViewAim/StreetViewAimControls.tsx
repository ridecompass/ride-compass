"use client";

import { useTranslations } from "next-intl";

import { Button, buttonVariants, CloseButton, MapCtrlLabel } from "@/components/ui/Button/Button";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import { cardVariants } from "@/components/ui/Card/Card";
import { StreetViewIcon } from "@/components/ui/icons/lucideIcons";
import { cn } from "@/lib/cn";
import { onAndroid, streetViewUrl, type StreetViewAim } from "@/lib/streetViewUrl";

/** 地図の右の列の、Street View の矢印を出す・しまうボタン。 */
export function StreetViewAimButton({
  aiming,
  disabled,
  onToggle,
}: {
  aiming: boolean;
  /** 地図の見えている所がまだ分からない間。 */
  disabled: boolean;
  onToggle: () => void;
}) {
  const t = useTranslations("map.streetView");
  return (
    <Button
      variant="mapCtrl"
      size="mapCtrl"
      aria-label={t("button")}
      aria-pressed={aiming}
      usage={t("buttonUsage")}
      className={cn(aiming && "inset-ring-2 inset-ring-accent")}
      disabled={disabled}
      onClick={onToggle}
    >
      <StreetViewIcon />
      <MapCtrlLabel>{t("buttonShort")}</MapCtrlLabel>
    </Button>
  );
}

/** 矢印を出している間の帯: 決め方を開く(i)・開く・閉じる(×)。 */
export function StreetViewAimBar({ aim, onEnd }: { aim: StreetViewAim; onEnd: () => void }) {
  const t = useTranslations("map.streetView");
  const tCommon = useTranslations("common");
  return (
    <div
      role="group"
      aria-label={t("bar")}
      className={cn(
        cardVariants({ variant: "float" }),
        "text-body pointer-events-auto flex w-[min(20rem,calc(100cqw-1.5rem-var(--map-ctrl-margin)-var(--map-ctrl-column-width)))] items-center gap-2 p-3 rounded-lg",
      )}
    >
      <InfoPopover triggerAriaLabel={tCommon("infoOf", { name: t("bar") })}>{t("hint")}</InfoPopover>
      {/* 押す前に決まったリンクにする（押してから開くと、iPhone の Safari が新しい窓を止め、Android の Chrome がアプリを開かない）。
          帯の幅に入らない狭い画面では、名前を折り返して帯に収める。 */}
      <a
        href={streetViewUrl(aim, onAndroid())}
        target="_blank"
        rel="noopener noreferrer"
        data-usage={t("openUsage")}
        className={cn(buttonVariants({ variant: "primary" }), "ml-auto min-w-0 shrink whitespace-normal text-center")}
      >
        {t("open")}
      </a>
      <CloseButton usage={t("closeUsage")} aria-label={tCommon("close")} onClick={onEnd} />
    </div>
  );
}
