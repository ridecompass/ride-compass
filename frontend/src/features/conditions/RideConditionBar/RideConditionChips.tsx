"use client";

import { useTranslations } from "next-intl";

import { ValueChip } from "@/components/ValueChip/ValueChip";
import {
  CRUISE_SPEED_LABEL,
  DepartureSetting,
  type RideConditionBarProps,
  SpeedSetting,
  speedText,
  useDepartureLabel,
} from "./RideConditionBar";

/** 出発時刻の札（スマホの板の旅程）。押すと出発時刻の部品だけを開く。 */
export function DepartureChip({
  ride,
  disclosure,
  changed,
}: {
  ride: RideConditionBarProps;
  disclosure: boolean;
  changed?: string;
}) {
  const t = useTranslations("conditions");
  const parts = useDepartureLabel(ride.departureTime);
  return (
    <ValueChip
      name={parts ? t("bar.withValue", { name: t("departure.name"), value: parts.join(" ") }) : t("departure.name")}
      usage={t("departure.usage")}
      disclosure={disclosure}
      linked={ride.linkedDeparture}
      changed={changed}
      label={
        // 別の日は日付も付くので、日付を時刻の上に小さく2段で入れ、札の幅を時刻だけのときと揃える。
        <span className="flex flex-col items-center leading-none">
          {parts === null
            ? t("departure.name")
            : parts.map((part, i) =>
                i === parts.length - 1 ? (
                  <span key={part}>{t("departure.at", { time: part })}</span>
                ) : (
                  <span key={part} className="text-caption">
                    {part}
                  </span>
                ),
              )}
        </span>
      }
    >
      <DepartureSetting
        departureTime={ride.departureTime}
        onDepartureTimeChange={ride.onDepartureTimeChange}
        onDepartureNow={ride.onDepartureNow}
      />
    </ValueChip>
  );
}

/** 巡航速度の札（スマホの板の旅程）。押すと巡航速度の部品だけを開く。 */
export function SpeedChip({
  ride,
  disclosure,
  changed,
}: {
  ride: RideConditionBarProps;
  disclosure: boolean;
  changed?: string;
}) {
  const t = useTranslations("conditions");
  const value = speedText(ride.speedKmh);
  return (
    <ValueChip
      name={t("bar.withValue", { name: t("speed.name"), value })}
      usage={t("speed.usage", { cruise: CRUISE_SPEED_LABEL })}
      disclosure={disclosure}
      linked={ride.linkedSpeed}
      changed={changed}
      label={value}
    >
      <SpeedSetting speedKmh={ride.speedKmh} onSpeedKmhChange={ride.onSpeedKmhChange} />
    </ValueChip>
  );
}
