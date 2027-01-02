import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/Button/Button";
import { Callout } from "@/components/ui/Callout/Callout";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import { textVariants } from "@/components/ui/Text/Text";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { RaindropIcon, SunIcon, ThermometerIcon, WindIcon } from "@/components/ui/icons/lucideIcons";
import { ForwardMark } from "@/components/ui/icons/marks";
import { cardinalLabel } from "@/lib/cardinalLabel";
import { cn } from "@/lib/cn";
import { DAY_MS } from "@/lib/duration";
import { formatKm } from "@/lib/numberFormat";
import { isPreviousRunTime, previousRunNotice } from "@/lib/previousRun";
import { formatJstHourMinute, isSameJstDay, jstParts, parseJstLocalValue } from "@/lib/time";
import { mapDisplay } from "@/types/generated/mapDisplay";
import type { AmedasObservation, AreaForecast, GridPointHours } from "@/types/weather";

import ForecastChart from "./ForecastChart";
import { forecastDay, slotAt, windRange, type DayChoice } from "./forecastDay";

export interface WeatherDetailProps {
  amedas: AmedasObservation;
  /** 近くの格子点の気温と降水量と、その取得の失敗。 */
  hours: GridPointHours | null;
  hoursError: string | null;
  /** 地域の予報と、その取得の失敗。 */
  forecast: AreaForecast | null;
  forecastError: string | null;
  /** 地図の向き（地図の上が真北から時計回りに何度か）。風の矢印をこの分だけ戻し、地図の上の向きに合わせる。 */
  mapBearingDeg: number;
  /** 地図に雨雲を出す。 */
  onShowRainRadar: () => void;
}

/** 欠けた値は「-」にする。 */
function decimal(value: number | null): string {
  return value === null ? "-" : value.toFixed(1);
}

/** 天気を押すと開く中身。上に今の観測値、その下に今日か明日の図を出す。 */
export default function WeatherDetail({
  amedas,
  hours,
  hoursError,
  forecast,
  forecastError,
  mapBearingDeg,
  onShowRainRadar,
}: WeatherDetailProps) {
  const t = useTranslations("conditions.forecast");
  const tCommon = useTranslations("common");
  // 開いた時の時刻。開いている間に正時をまたいでも、図の横軸を動かさない。
  const [now] = useState(() => new Date());
  const [choice, setChoice] = useState<DayChoice>("today");
  const [selected, setSelected] = useState<number | null>(null);
  // 観測値は前の日に取ったものが残っていることがあるので、出す日の分を日付で選ぶ。
  const shownDate = new Date(now.getTime() + (choice === "today" ? 0 : DAY_MS));
  const twilight =
    [amedas.twilight, amedas.tomorrow_twilight].find(
      (candidate) => candidate !== null && isSameJstDay(new Date(candidate.sunrise), shownDate),
    ) ?? null;
  const day = forecastDay(choice, now, hours, forecast, twilight);

  const chosen = day.hours.find(({ at }) => at === selected);
  const chosenSlot = chosen && slotAt(day, chosen.at);
  const chosenValues = chosen && [
    t("temperature", { value: decimal(chosen.temperatureC) }),
    t("precipitation", { value: decimal(chosen.precipitationMm) }),
    ...(chosenSlot ? [t("maxWind", { range: windRange(chosenSlot) })] : []),
  ];
  const chosenHour = chosen && t("hour", { hour: String(chosen.at) });

  const issuedAt = (time: Date) => {
    const { month, day: date, hour } = jstParts(time);
    return isSameJstDay(time, now)
      ? t("hour", { hour: String(hour) })
      : t("issuedOnDay", { month: String(month), day: String(date), hour: String(hour) });
  };

  return (
    <>
      <CurrentValues amedas={amedas} />
      <div className="mt-2 flex items-center justify-between gap-2 border-t border-border pt-2">
        <ToggleGroup
          variant="compact"
          value={choice}
          onValueChange={(next) => {
            setChoice(next as DayChoice);
            setSelected(null);
          }}
          aria-label={t("dayLabel")}
          usage={t("dayUsage")}
        >
          <ToggleGroupItem value="today">{t("today")}</ToggleGroupItem>
          <ToggleGroupItem value="tomorrow">{t("tomorrow")}</ToggleGroupItem>
        </ToggleGroup>
        <p data-chart-readout="" className="text-hint flex items-center gap-1.5 whitespace-nowrap tabular-nums">
          {chosenValues ? (
            <>
              <b>{chosenHour}</b>
              {chosenValues.map((value) => (
                <span key={value}>{value}</span>
              ))}
            </>
          ) : (
            twilight && (
              <>
                <span className="text-warning">
                  <SunIcon size={13} />
                </span>
                {choice === "tomorrow" && (
                  <span>{t("sunrise", { time: formatJstHourMinute(new Date(twilight.sunrise)) })}</span>
                )}
                <span>{t("sunset", { time: formatJstHourMinute(new Date(twilight.sunset)) })}</span>
              </>
            )
          )}
        </p>
      </div>
      {(hours !== null || forecast !== null) && (
        <div className="mt-1.5">
          <ForecastChart
            day={day}
            mapBearingDeg={mapBearingDeg}
            selected={selected}
            onSelect={setSelected}
            selectedText={chosenValues && [chosenHour, ...chosenValues].join(" ")}
          />
        </div>
      )}
      {hours === null && hoursError !== null && (
        <p className={cn(textVariants({ variant: "note" }), "mt-1")}>{t("hoursFailed")}</p>
      )}
      {forecast === null && forecastError !== null && (
        <p className={cn(textVariants({ variant: "note" }), "mt-1")}>{t("forecastFailed")}</p>
      )}
      {hours?.times.some((time) => isPreviousRunTime(parseJstLocalValue(time), hours.latest_run_end)) && (
        <Callout tone="warning" className="mt-1">
          {previousRunNotice(hours.latest_run_end)}
        </Callout>
      )}
      <div className="mt-1 flex items-center justify-between gap-2 whitespace-nowrap">
        <p className={cn(textVariants({ variant: "note" }), "flex items-center gap-1")}>
          {forecast === null ? t("calculated") : t("issued", { at: issuedAt(new Date(forecast.reported_at)) })}
          <InfoPopover triggerAriaLabel={tCommon("infoOf", { name: t("sources") })}>
            <SourceNote>
              {t("observedSource", {
                station: amedas.station_name,
                time: formatJstHourMinute(new Date(amedas.observed_at)),
              })}
            </SourceNote>
            {forecast !== null && <SourceNote>{t("forecastSource")}</SourceNote>}
            {hours !== null && (
              <SourceNote>
                {t("calculatedSource", {
                  direction: cardinalLabel(hours.bearing_deg),
                  km: formatKm(hours.distance_km),
                })}
                {mapDisplay.modelValueDisclaimer}
              </SourceNote>
            )}
          </InfoPopover>
        </p>
        <Button variant="text" size="sm" usage={t("rainRadarUsage")} onClick={onShowRainRadar}>
          {t("rainRadar")}
          <ForwardMark />
        </Button>
      </div>
    </>
  );
}

/** 出所の説明の1段落（(i)の説明は`p`の中に描かれるので、`p`を重ねない）。 */
function SourceNote({ children }: { children: ReactNode }) {
  return <span className="mt-1 block first:mt-0">{children}</span>;
}

/** 今の観測値。大きい値と、その下に関わる値を1つ添える。 */
function CurrentValues({ amedas }: { amedas: AmedasObservation }) {
  const t = useTranslations("conditions.weather");
  const sub = (value: number | null, text: (value: string) => string) =>
    value === null ? null : text(value.toFixed(1));
  return (
    <dl className="m-0 flex justify-between gap-2">
      <CurrentValue
        icon={<ThermometerIcon size={16} />}
        term={t("temperature")}
        value={decimal(amedas.temperature_c)}
        unit="℃"
        sub={sub(amedas.apparent_temperature_c, (value) => t("apparent", { value }))}
      />
      <CurrentValue
        icon={<WindIcon size={16} />}
        term={t("wind")}
        value={[amedas.wind_direction?.label, decimal(amedas.wind_speed_ms)].filter(Boolean).join(" ")}
        unit="m/s"
        sub={sub(amedas.max_gust_ms, (value) => t("gust", { value }))}
      />
      <CurrentValue
        icon={<RaindropIcon size={16} />}
        term={t("precipitation")}
        value={decimal(amedas.precipitation_10min_mm)}
        unit="mm"
        sub={sub(amedas.precipitation_24h_mm, (value) => t("precipitation24h", { value }))}
      />
    </dl>
  );
}

interface CurrentValueProps {
  icon: ReactNode;
  term: string;
  value: string;
  unit: string;
  sub: string | null;
}

function CurrentValue({ icon, term, value, unit, sub }: CurrentValueProps) {
  return (
    <div className="flex gap-1 whitespace-nowrap tabular-nums">
      <dt className="pt-0.5 text-muted">
        {icon}
        <span className="sr-only">{term}</span>
      </dt>
      <dd className="m-0 leading-tight">
        <span className={textVariants({ variant: "heading" })}>{value}</span>
        <span className="text-caption text-muted">{unit}</span>
        {sub !== null && <span className={cn(textVariants({ variant: "note" }), "block")}>{sub}</span>}
      </dd>
    </div>
  );
}
