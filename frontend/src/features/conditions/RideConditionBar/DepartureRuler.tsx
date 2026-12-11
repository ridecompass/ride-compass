"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/Button/Button";
import { BackToNowIcon } from "@/components/ui/icons/lucideIcons";
import { ForwardMark, PreviousMark } from "@/components/ui/icons/marks";
import Ruler from "@/components/ui/Ruler/Ruler";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { useStoredState } from "@/hooks/useStoredState";
import { nearestTimeIndex } from "@/lib/time";

import {
  buildDepartureFrames,
  buildDepartureTimeline,
  DEPARTURE_MAJOR_TICK_EVERY,
  DEPARTURE_TICK_SPACING_PX,
  DEPARTURE_STEPS,
  isDepartureStep,
  NOW_INDEX,
  type DepartureStep,
} from "./departureTimeline";

const DEPARTURE_STEP_STORAGE_KEY = "ridecompass:departure-step";

interface DepartureRulerProps {
  departureTime: Date;
  onDepartureTimeChange: (time: Date) => void;
  /** 「今」への追従へ戻す。 */
  onDepartureNow: () => void;
}

/** 出発時刻を選ぶルーラー（選んだ日時は針の上の札に出る）と、刻みの切り替え・1コマ送り・現在へ戻すボタン。
 * 目盛りは描き始めた（ポップオーバーを開いた）時刻を基準に作る——開いたまま長時間放置されても「現在」ボタン・目盛りの
 * 基準がずれないよう、開くたびに基準を取り直す。刻みは端末に覚える。 */
export default function DepartureRuler({ departureTime, onDepartureTimeChange, onDepartureNow }: DepartureRulerProps) {
  const t = useTranslations("conditions");
  const name = t("departure.name");
  const [anchor] = useState(() => new Date());
  const [step, setStep] = useStoredState<DepartureStep>(DEPARTURE_STEP_STORAGE_KEY, t("departure.stepName"), "hour");
  const { timeline, frames } = useMemo(() => {
    const timeline = buildDepartureTimeline(anchor, step);
    return { timeline, frames: buildDepartureFrames(timeline, step) };
  }, [anchor, step]);
  const index = nearestTimeIndex(timeline, departureTime);
  // 「今」の目盛りを選んだら、その時刻に固定せず「今」への追従へ戻す——固定すると、
  // 放置するうちに過去になり、予報のレイヤーの範囲から外れて表示が消える。
  const select = (next: number) => (next === NOW_INDEX ? onDepartureNow() : onDepartureTimeChange(timeline[next]));

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <ToggleGroup
          value={step}
          onValueChange={(next) => {
            if (!isDepartureStep(next)) return;
            setStep(next);
            onDepartureNow();
          }}
          aria-label={t("timeSlider.step", { name })}
          usage={t("timeSlider.stepUsage")}
        >
          {DEPARTURE_STEPS.map((option) => (
            <ToggleGroupItem key={option.value} value={option.value} className="py-0.5">
              {option.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <div className="flex items-center gap-1">
          {/* 端では押せないので、動かした先は必ず範囲の中。 */}
          <Button
            usage={t("timeSlider.previousUsage")}
            variant="stepper"
            className="touch-none"
            onClick={() => select(index - 1)}
            disabled={index <= 0}
            aria-label={t("timeSlider.previousLabel", { name })}
            title={t("timeSlider.previous")}
          >
            <PreviousMark />
          </Button>
          <Button
            usage={t("timeSlider.nextUsage")}
            variant="stepper"
            className="touch-none"
            onClick={() => select(index + 1)}
            disabled={index >= frames.length - 1}
            aria-label={t("timeSlider.nextLabel", { name })}
            title={t("timeSlider.next")}
          >
            <ForwardMark />
          </Button>
          {/* 「今」のコマへは飛ばない（目盛りへ丸めた近似で、実時刻より粗い）。 */}
          <Button
            variant="stepper"
            className="touch-none"
            onClick={onDepartureNow}
            disabled={index === NOW_INDEX}
            aria-label={t("timeSlider.nowLabel", { name })}
            usage={t("timeSlider.nowUsage")}
          >
            <BackToNowIcon />
          </Button>
        </div>
      </div>
      <Ruler
        usage={t("timeSlider.rulerUsage")}
        frames={frames}
        index={index}
        onIndexChange={select}
        ariaLabel={name}
        className="touch-none"
        majorTickEvery={DEPARTURE_MAJOR_TICK_EVERY[step]}
        tickSpacingPx={DEPARTURE_TICK_SPACING_PX[step]}
        // 「今」より前（過去）は選べない。
        pinStart
      />
    </div>
  );
}
