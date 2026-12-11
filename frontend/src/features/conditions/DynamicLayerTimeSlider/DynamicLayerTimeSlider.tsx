"use client";

import { Button } from "@/components/ui/Button/Button";
import { BackToNowIcon } from "@/components/ui/icons/lucideIcons";
import Ruler, { type RulerFrame } from "@/components/ui/Ruler/Ruler";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { useTranslations } from "next-intl";
import { ForwardMark, PreviousMark } from "@/components/ui/icons/marks";

interface DynamicLayerTimeSliderProps {
  /** コマの`label`は日付付きの日時（目盛りの文字は日付を持たないので、日付をまたぐ曖昧さはこれが解く）。 */
  frames: readonly RulerFrame[];
  /** framesの添字（framesは1コマ以上）。 */
  index: number;
  onIndexChange: (index: number) => void;
  /** 「今」にあたる添字。「現在」ボタンを押せなくする判定にだけ使う。 */
  currentIndex: number;
  /** 「現在」ボタン。`currentIndex`へは飛ばない（目盛りへ丸めた近似で、実時刻より粗い）。 */
  onNow: () => void;
  ariaLabel: string;
  /** 目盛りの刻みの選択肢。目盛りの上の行の左に切り替えとして出し、同じ行の右に送りと現在へ戻すボタンを並べる。 */
  steps: readonly { value: string; label: string }[];
  step: string;
  onStepChange: (step: string) => void;
}

/** 出発時刻を選ぶルーラー（選んだ日時は針の上の札に出る）と、刻みの切り替え・1コマ送り・現在へ戻すボタン。時刻の計算は知らない（コマの並びは呼ぶ側が作る）。 */
export default function DynamicLayerTimeSlider({
  frames,
  index,
  onIndexChange,
  currentIndex,
  onNow,
  ariaLabel,
  steps,
  step,
  onStepChange,
}: DynamicLayerTimeSliderProps) {
  const t = useTranslations("conditions.timeSlider");
  // 端では押せないので、動かした先は必ず範囲の中。
  const stepIndex = (delta: number) => onIndexChange(index + delta);

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <ToggleGroup
          value={step}
          onValueChange={onStepChange}
          aria-label={t("step", { name: ariaLabel })}
          usage={t("stepUsage")}
        >
          {steps.map((option) => (
            <ToggleGroupItem key={option.value} value={option.value} className="py-0.5">
              {option.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <div className="flex items-center gap-1">
          <Button
            usage={t("previousUsage")}
            variant="stepper"
            className="touch-none"
            onClick={() => stepIndex(-1)}
            disabled={index <= 0}
            aria-label={t("previousLabel", { name: ariaLabel })}
            title={t("previous")}
          >
            <PreviousMark />
          </Button>
          <Button
            usage={t("nextUsage")}
            variant="stepper"
            className="touch-none"
            onClick={() => stepIndex(1)}
            disabled={index >= frames.length - 1}
            aria-label={t("nextLabel", { name: ariaLabel })}
            title={t("next")}
          >
            <ForwardMark />
          </Button>
          <Button
            variant="stepper"
            className="touch-none"
            onClick={onNow}
            disabled={index === currentIndex}
            aria-label={t("nowLabel", { name: ariaLabel })}
            usage={t("nowUsage")}
          >
            <BackToNowIcon />
          </Button>
        </div>
      </div>
      <Ruler
        usage={t("rulerUsage")}
        frames={frames}
        index={index}
        onIndexChange={onIndexChange}
        ariaLabel={ariaLabel}
        className="touch-none"
        // 先頭のコマは「今」で、それより前（過去）は選べない。
        pinStart
      />
    </div>
  );
}
