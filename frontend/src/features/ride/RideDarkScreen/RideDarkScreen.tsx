import { TurnArrow, turnLabel } from "@/components/TurnArrow/TurnArrow";
import type { TurnShape } from "@/components/TurnArrow/turnShape";
import { Button, MapCtrlLabel } from "@/components/ui/Button/Button";
import { GoalFlagIcon, OffRouteIcon } from "@/components/ui/icons/icons";
import { DarkScreenIcon, VoiceOffIcon, VoiceOnIcon } from "@/components/ui/icons/lucideIcons";
import { formatAlongDistance } from "@/lib/geoDistance";
import { useTranslations } from "next-intl";

import type { UpcomingTurn } from "../nextTurn";
import { cn } from "@/lib/cn";

/** 音声案内を入れている間、地図の右の列に置く、黒の画面へ入るボタン。 */
export function RideDarkScreenButton({ onEnter }: { onEnter: () => void }) {
  const t = useTranslations("ride.darkScreen");
  return (
    <Button variant="mapCtrl" size="mapCtrl" onClick={onEnter} aria-label={t("label")} usage={t("enterUsage")}>
      <DarkScreenIcon />
      <MapCtrlLabel>{t("label")}</MapCtrlLabel>
    </Button>
  );
}

interface RideDarkScreenProps {
  turn: (UpcomingTurn & { shape: TurnShape }) | null;
  /** ルートを外れているか。外れている間は曲がる所の代わりに外れたことを出す。 */
  offRoute: boolean;
  /** ルートの残り（km）。曲がる所が無い間に出す。まだ現在地をルートへ当てていなければnull。 */
  remainingKm: number | null;
  voiceOn: boolean;
  onVoiceToggle: () => void;
  onExit: () => void;
}

/**
 * 走行モードの間、画面全体を覆うほぼ黒の画面。ルートを外れていればそのことを、外れていなければ次に曲がる所の絵と距離を、曲がる所が
 * 残っていなければルートの残りを、音声案内の入り切りと一緒に暗い灰色で出す。
 * 地図の上に重ねるだけで地図と走行モードは描いたままなので、位置の更新と読み上げは止まらない。入り切りのほかの所に触れると地図に戻る。
 */
export default function RideDarkScreen({
  turn,
  offRoute,
  remainingKm,
  voiceOn,
  onVoiceToggle,
  onExit,
}: RideDarkScreenProps) {
  const t = useTranslations("ride");
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("darkScreen.label")}
      className={cn("fixed inset-0 z-(--z-ride-dark)", "bg-black hover:enabled:bg-black")}
    >
      <Button
        variant="ghost"
        size="bare"
        onClick={onExit}
        aria-label={t("darkScreen.exit")}
        usage={t("darkScreen.exitUsage")}
        className={cn("absolute inset-0 border-0", "bg-black hover:enabled:bg-black", "rounded-none")}
      />
      <div
        className={cn(
          "pointer-events-none relative flex h-full flex-col items-center justify-center gap-4",
          "text-white/40 border-white/27 hover:enabled:text-white/40",
        )}
      >
        {offRoute ? (
          <>
            <OffRouteIcon size={120} />
            <p className={cn("text-glance", "px-4 text-center", "leading-tight", "font-bold")}>{t("offRoute")}</p>
          </>
        ) : turn !== null ? (
          <>
            <TurnArrow shape={turn.shape} size={120} />
            <p className={cn("text-glance-lg", "tabular-nums", "leading-none", "font-bold")}>
              {formatAlongDistance(turn.distanceM)} {turnLabel(turn.direction)}
            </p>
          </>
        ) : (
          remainingKm !== null && (
            <>
              <GoalFlagIcon size={120} />
              <p className={cn("text-glance-lg", "tabular-nums", "leading-none", "font-bold")}>
                {t("darkScreen.remaining", { distance: formatAlongDistance(remainingKm * 1000) })}
              </p>
            </>
          )
        )}
        <Button
          variant="ghost"
          size="bare"
          onClick={onVoiceToggle}
          aria-label={t("voice.label")}
          aria-pressed={voiceOn}
          usage={t("darkScreen.voiceUsage")}
          className={cn(
            "pointer-events-auto mt-12 gap-2 border-2 px-7 py-3.5",
            "text-title",
            "bg-black hover:enabled:bg-black",
            "text-white/40 border-white/27 hover:enabled:text-white/40",
            "rounded-full",
            "font-bold",
          )}
        >
          {voiceOn ? <VoiceOnIcon size={24} /> : <VoiceOffIcon size={24} />}
          {t("darkScreen.voiceState", { on: String(voiceOn) })}
        </Button>
      </div>
    </div>
  );
}
