"use client";

import { cn } from "@/lib/cn";
import { LENS_LINK_CLASS, LENS_LINK_DESCRIPTION } from "@/lib/lensLink";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { focusPopoverItself } from "@/components/ValueChip/ValueChip";
import { useTranslations } from "next-intl";
import { useMemo, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from "react";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import { departureLabelParts } from "@/features/conditions/rideConditions";
import { clampSpeedKmh, MAX_SPEED_KMH, MIN_SPEED_KMH } from "@/lib/assumedSpeed";

import DynamicLayerTimeSlider from "@/features/conditions/DynamicLayerTimeSlider/DynamicLayerTimeSlider";
import { nearestTimeIndex, parseJstLocalValue, toJstLocalValue } from "@/lib/time";
import { ClockIcon, SpeedGaugeIcon } from "@/components/ui/icons/lucideIcons";
import { useStoredState } from "@/hooks/useStoredState";
import {
  buildDepartureFrames,
  buildDepartureTimeline,
  DEPARTURE_STEPS,
  isDepartureStep,
  type DepartureStep,
} from "./departureTimeline";
import { Button } from "@/components/ui/Button/Button";
import { NumberInput } from "@/components/ui/NumberInput/NumberInput";
import Ruler, { RULER_BADGE_CLASS, type RulerFrame } from "@/components/ui/Ruler/Ruler";
import { Input } from "@/components/ui/Input/Input";
import { textVariants } from "@/components/ui/Text/Text";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";

/** 巡航速度が何の速さか（backendの走行モデルが逆算に使う条件）。 */
export const CRUISE_SPEED_LABEL = routeGenerateConfig.cruise_speed_label;

/** 区間ごとの速度の決め方（backendの走行モデルの決まり）。 */
const TRAVEL_MODEL_WORDING = routeGenerateConfig.travel_model_wording;

export interface RideConditionBarProps {
  /** 出発時刻（気象レイヤーの表示時刻と同じ共有state）。 */
  departureTime: Date;
  onDepartureTimeChange: (time: Date) => void;
  /** 「今」へ戻す。時刻を選ぶのとは別の操作——選んだ時刻はそこへ留まるが、「今」は
   * 時間の経過に追従する状態へ戻すため、`onDepartureTimeChange(new Date())`では代用
   * できない（現在時刻でピン留めされ、実況の更新から取り残される）。 */
  onDepartureNow: () => void;
  /** 巡航速度（km/h）。 */
  speedKmh: number;
  onSpeedKmhChange: (speedKmh: number) => void;
  /** いまの「負荷の色分け」の周りの道の塗りが、出発時刻・巡航速度で決まっている。 */
  linkedDeparture: boolean;
  linkedSpeed: boolean;
}

const subscribeNothing = () => () => {};

/** 巡航速度の目盛り。1km/h刻みで、10km/hごとに長い線と数字を、その間の5km/hに中の線を置く。 */
const SPEED_FRAMES: RulerFrame[] = Array.from({ length: MAX_SPEED_KMH - MIN_SPEED_KMH + 1 }, (_, i) => {
  const kmh = MIN_SPEED_KMH + i;
  const tick = kmh % 10 === 0 ? "major" : kmh % 5 === 0 ? "mid" : undefined;
  return { label: speedText(kmh), tick, tickLabel: tick === "major" ? String(kmh) : undefined };
});

/** 巡航速度の目盛りの針の上の札。押すと、札の場所で数値を打てる欄に替わり、欄を離れると札へ戻る。 */
function SpeedBadge({ speedKmh, onSpeedKmhChange }: Pick<RideConditionBarProps, "speedKmh" | "onSpeedKmhChange">) {
  const t = useTranslations("conditions.speed");
  const [typing, setTyping] = useState(false);
  if (!typing) {
    return (
      <Button
        variant="primary"
        size="bare"
        className={RULER_BADGE_CLASS}
        onClick={() => setTyping(true)}
        aria-label={t("typeLabel", { value: speedText(speedKmh) })}
        usage={t("typeUsage")}
      >
        {speedText(speedKmh)}
      </Button>
    );
  }
  return (
    <span className="flex h-6 items-center gap-1">
      <NumberInput
        // 札を押して出した欄なので、そのまま打てるようにする。
        autoFocus
        commitOn="commit"
        aria-label={t("input")}
        data-usage={t("inputUsage", { cruise: CRUISE_SPEED_LABEL })}
        inputMode="numeric"
        min={MIN_SPEED_KMH}
        max={MAX_SPEED_KMH}
        step={1}
        value={speedKmh}
        onValueChange={(next) => onSpeedKmhChange(clampSpeedKmh(next))}
        onBlur={() => setTyping(false)}
        onKeyDown={(e) => e.key === "Enter" && setTyping(false)}
        className="h-6 w-16 tabular-nums"
      />
      <span className={textVariants({ variant: "hint" })}>km/h</span>
    </span>
  );
}

/** 列のアイコンボタン。アイコンの下へ現在値を出し、読み上げ（aria-label）・ホバー（title）は同じ名前から作る。
 * `PopoverTrigger asChild`が開閉の props と ref をここへ渡すので、受けたものはそのままボタンへ通す。 */
function ConditionTrigger({
  name,
  icon,
  children,
  linked,
  ...buttonProps
}: { name: string; icon: ReactNode; linked: boolean } & ComponentProps<typeof Button>) {
  const t = useTranslations("conditions.bar");
  return (
    <Button
      {...buttonProps}
      variant="mapCtrl"
      size="mapCtrl"
      className={cn("h-auto min-h-(--map-ctrl-button-size) flex-col gap-px py-0.5", linked && LENS_LINK_CLASS)}
      aria-description={linked ? LENS_LINK_DESCRIPTION : undefined}
      aria-label={t("trigger", { name })}
      title={name}
    >
      {icon}
      <span className="text-caption flex flex-col items-center whitespace-nowrap leading-none font-semibold">
        {children}
      </span>
    </Button>
  );
}

const DEPARTURE_STEP_STORAGE_KEY = "ridecompass:departure-step";

/** 出発時刻のドラッグタイムライン。目盛りは描き始めた（ポップオーバーを開いた）時刻を基準に作る——開いたまま
 * 長時間放置されても「現在」ボタン・目盛りの基準がずれないよう、開くたびに基準を取り直す。刻みは端末に覚える。 */
function DepartureRuler({
  departureTime,
  onDepartureTimeChange,
  onDepartureNow,
}: Pick<RideConditionBarProps, "departureTime" | "onDepartureTimeChange" | "onDepartureNow">) {
  const t = useTranslations("conditions.departure");
  const [anchor] = useState(() => new Date());
  const [step, setStep] = useStoredState<DepartureStep>(DEPARTURE_STEP_STORAGE_KEY, t("stepName"), "hour");
  const { timeline, frames } = useMemo(() => {
    const timeline = buildDepartureTimeline(anchor, step);
    return { timeline, frames: buildDepartureFrames(timeline, step) };
  }, [anchor, step]);
  // 先頭の目盛りは「今」（開いた時刻を刻みへ切り下げた時刻）。「今」に追従する出発時刻も同じく切り下げてある。
  const nowIndex = 0;
  return (
    <DynamicLayerTimeSlider
      frames={frames}
      index={nearestTimeIndex(timeline, departureTime)}
      // 「今」の目盛りを選んだら、その時刻に固定せず「今」への追従へ戻す——固定すると、
      // 放置するうちに過去になり、予報のレイヤーの範囲から外れて表示が消える。
      onIndexChange={(index) => (index === nowIndex ? onDepartureNow() : onDepartureTimeChange(timeline[index]))}
      currentIndex={nowIndex}
      onNow={onDepartureNow}
      ariaLabel={t("name")}
      steps={DEPARTURE_STEPS}
      step={step}
      onStepChange={(next) => {
        if (!isDepartureStep(next)) return;
        setStep(next);
        onDepartureNow();
      }}
    />
  );
}

/** 出発時刻の部品: 見出しと日時の欄、刻みと送りと目盛り。 */
export function DepartureSetting({
  departureTime,
  onDepartureTimeChange,
  onDepartureNow,
}: Pick<RideConditionBarProps, "departureTime" | "onDepartureTimeChange" | "onDepartureNow">) {
  const t = useTranslations("conditions");
  return (
    <section className="flex flex-col gap-1">
      {/* 吹き出しが日時の欄と見出しを並べ切れない幅では、欄を見出しの下へ回す。 */}
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <h2 className={textVariants({ variant: "label" })}>{t("departure.heading")}</h2>
        <Input
          type="datetime-local"
          aria-label={t("departure.input")}
          data-usage={t("departure.inputUsage")}
          value={toJstLocalValue(departureTime)}
          onChange={(e) => {
            const next = parseJstLocalValue(e.target.value);
            if (!Number.isNaN(next.getTime())) onDepartureTimeChange(next);
          }}
          className="h-8 tabular-nums"
        />
      </div>
      <DepartureRuler
        departureTime={departureTime}
        onDepartureTimeChange={onDepartureTimeChange}
        onDepartureNow={onDepartureNow}
      />
    </section>
  );
}

/** 巡航速度の部品: 見出しと目盛り（針の上の札で数値も打てる）、何の速さかの補足。 */
export function SpeedSetting({
  speedKmh,
  onSpeedKmhChange,
}: Pick<RideConditionBarProps, "speedKmh" | "onSpeedKmhChange">) {
  const t = useTranslations("conditions");
  return (
    <section className="flex flex-col gap-1">
      <h2 className={textVariants({ variant: "label" })}>{t("speed.name")}</h2>
      <Ruler
        frames={SPEED_FRAMES}
        index={speedKmh - MIN_SPEED_KMH}
        onIndexChange={(i) => onSpeedKmhChange(MIN_SPEED_KMH + i)}
        ariaLabel={t("speed.slider")}
        className="touch-pan-y"
        usage={t("speed.rulerUsage", { cruise: CRUISE_SPEED_LABEL })}
        badge={<SpeedBadge speedKmh={speedKmh} onSpeedKmhChange={onSpeedKmhChange} />}
      />
      <div className="flex items-center gap-1">
        <p className={textVariants({ variant: "hint" })}>{CRUISE_SPEED_LABEL}</p>
        <InfoPopover triggerAriaLabel={t("speed.info")}>
          <p>
            <GuideText text={t("speed.notAverage", { cruise: CRUISE_SPEED_LABEL })} />
          </p>
          <p>
            <GuideText text={TRAVEL_MODEL_WORDING} />
          </p>
        </InfoPopover>
      </div>
    </section>
  );
}

/** 出発時刻と巡航速度を1つの面に並べる。どちらのボタンから開いてもこの面を出す。 */
function RideConditionPanel({
  departureTime,
  onDepartureTimeChange,
  onDepartureNow,
  speedKmh,
  onSpeedKmhChange,
}: Omit<RideConditionBarProps, "linkedDeparture" | "linkedSpeed">) {
  return (
    <PopoverContent
      className="flex w-[min(90vw,26rem)] max-w-(--radix-popover-content-available-width) flex-col gap-3 px-3 py-2"
      side="left"
      align="start"
      onOpenAutoFocus={focusPopoverItself}
    >
      <DepartureSetting
        departureTime={departureTime}
        onDepartureTimeChange={onDepartureTimeChange}
        onDepartureNow={onDepartureNow}
      />
      <SpeedSetting speedKmh={speedKmh} onSpeedKmhChange={onSpeedKmhChange} />
    </PopoverContent>
  );
}

/** 出発時刻の札の文（別の日なら日付と時刻、今日は時刻だけ）。描いた時刻で決まるので、ハイドレーションが済むまでは null。 */
export function useDepartureLabel(departureTime: Date): string[] | null {
  // ページはビルド時に描かれるので、サーバーとハイドレーションの描画では出さず、ハイドレーションのあとに出す（出すとビルドの時刻の
  // 文言とずれ、ハイドレーションが不一致で失敗する）。
  const hydrated = useSyncExternalStore(
    subscribeNothing,
    () => true,
    () => false,
  );
  return hydrated ? departureLabelParts(departureTime, new Date()) : null;
}

export function speedText(kmh: number): string {
  return `${kmh}km/h`;
}

// 地図右上の走行条件アイコン列。走行条件はルートの評価と気象の表示時刻の両方に効くので、ルート設定フォームではなく
// 地図の上に常時置き、拡大・縮小と方位磁針と同じ列の幅のアイコンボタンに揃える。
export default function RideConditionBar({
  departureTime,
  onDepartureTimeChange,
  onDepartureNow,
  speedKmh,
  onSpeedKmhChange,
  linkedDeparture,
  linkedSpeed,
}: RideConditionBarProps) {
  const t = useTranslations("conditions");
  const departureLabel = useDepartureLabel(departureTime);
  const departureName = departureLabel
    ? t("bar.withValue", { name: t("departure.name"), value: departureLabel.join(" ") })
    : t("departure.name");
  const speedLabel = speedText(speedKmh);
  const panel = { departureTime, onDepartureTimeChange, onDepartureNow, speedKmh, onSpeedKmhChange };

  return (
    <div
      className="pointer-events-auto flex flex-col gap-(--map-ctrl-stack-gap)"
      role="group"
      aria-label={t("bar.label")}
    >
      <Popover>
        <PopoverTrigger asChild>
          <ConditionTrigger
            name={departureName}
            icon={<ClockIcon />}
            linked={linkedDeparture}
            usage={t("departure.usage")}
          >
            {/* 別の日は日付も付くため、列の幅に収まるよう日付と時刻を2行に分ける。時刻には「発」を添え、何の時刻かを文字で示す。 */}
            {departureLabel?.map((part, i) => (
              <span key={part} className="block">
                {i === departureLabel.length - 1 ? t("departure.at", { time: part }) : part}
              </span>
            ))}
          </ConditionTrigger>
        </PopoverTrigger>
        <RideConditionPanel {...panel} />
      </Popover>

      <Popover>
        <PopoverTrigger asChild>
          <ConditionTrigger
            name={t("bar.withValue", { name: t("speed.name"), value: speedLabel })}
            icon={<SpeedGaugeIcon />}
            linked={linkedSpeed}
            usage={t("speed.usage", { cruise: CRUISE_SPEED_LABEL })}
          >
            {speedLabel}
          </ConditionTrigger>
        </PopoverTrigger>
        <RideConditionPanel {...panel} />
      </Popover>
    </div>
  );
}
