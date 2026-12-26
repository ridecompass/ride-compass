import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import {
  RaindropIcon,
  SelectedSpotIcon,
  ThermometerIcon,
  WindDirectionArrowIcon,
  WindIcon,
} from "@/components/ui/icons/lucideIcons";
import { Callout } from "@/components/ui/Callout/Callout";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import { textVariants } from "@/components/ui/Text/Text";
import { cardinalLabel, downwindOnMapDeg } from "@/lib/cardinalLabel";
import { cn } from "@/lib/cn";
import { formatKm } from "@/lib/numberFormat";
import { isPreviousRunTime, previousRunNotice } from "@/lib/previousRun";
import { jstParts, parseJstLocalValue } from "@/lib/time";
import { mapDisplay } from "@/types/generated/mapDisplay";
import weatherScales from "@/types/generated/weather-scales.json";
import type { GridPointToday as GridPointTodayValues } from "@/types/weather";

interface GridPointTodayProps {
  today: GridPointTodayValues | null;
  error: string | null;
  /** 地図の向き。風の矢印を地図の上の向きに合わせる。 */
  mapBearingDeg: number;
}

function decimal(value: number | null): string {
  return value == null ? "-" : value.toFixed(1);
}

/** 降っていない量は「-」にして（表では薄くする）、降る時間を目で拾えるようにする。 */
function precipitation(value: number | null): string {
  return value == null || value < weatherScales.precipitation_none_below_mm ? "-" : value.toFixed(1);
}

/** 表の行の見出し。アイコンだけを見せ、項目と単位は読み上げに回す。 */
function RowHead({ name, children }: { name: string; children: ReactNode }) {
  return (
    <th scope="row" className="sticky left-0 pr-1 bg-surface font-normal text-muted">
      {children}
      <span className="sr-only">{name}</span>
    </th>
  );
}

// 値は利用者の地点ではなく、最寄りの格子点の値そのもの。地点の値と読ませないよう、格子点の方位と距離を見出し「今日」の隣に置く。
// 最も高い・低い値は、並べた1時間ごとの値の幅として出し、日の最高・最低気温と読める名前にしない。
export default function GridPointToday({ today, error, mapBearingDeg }: GridPointTodayProps) {
  const t = useTranslations("conditions.gridPoint");
  const tCommon = useTranslations("common");
  if (!today) {
    if (!error) return null;
    return <p className={cn(textVariants({ variant: "note" }), "mt-2 pt-2 border-t border-border")}>{t("failed")}</p>;
  }

  const hours = today.times.map((time) => t("hour", { hour: String(jstParts(parseJstLocalValue(time)).hour) }));
  const showsPreviousRun = today.times.some((time) =>
    isPreviousRunTime(parseJstLocalValue(time), today.latest_run_end),
  );

  return (
    <section aria-label={t("label")} className="mt-2 pt-2 border-t border-border">
      <p className={cn(textVariants({ variant: "note" }), "flex items-center gap-2")}>
        <span className="tracking-wide font-bold">{t("today")}</span>
        <InfoPopover triggerAriaLabel={tCommon("infoOf", { name: t("label") })}>
          {mapDisplay.modelValueDisclaimer}
        </InfoPopover>
        <span className="inline-flex items-center gap-0.5 tabular-nums">
          <SelectedSpotIcon size={12} />
          {cardinalLabel(today.bearing_deg)}
          {t("distance", { km: formatKm(today.distance_km) })}
        </span>
      </p>
      <p className="mt-1 grid grid-cols-3 tabular-nums font-bold">
        <span className="sr-only">{t("hourlyRange")}</span>
        <span className="inline-flex items-center gap-0.5">
          <ThermometerIcon size={14} />
          <span className="sr-only">{t("rangeTemperature")}</span>
          {decimal(today.lowest_hourly_temperature_c)}〜{decimal(today.highest_hourly_temperature_c)}℃
        </span>
        <span className="inline-flex items-center gap-0.5">
          <RaindropIcon size={14} />
          <span className="sr-only">{t("rangePrecipitation")}</span>〜
          {precipitation(today.highest_hourly_precipitation_mm)}
          mm
        </span>
        <span className="inline-flex items-center gap-0.5">
          <WindIcon size={14} />
          <span className="sr-only">{t("rangeWind")}</span>〜{decimal(today.highest_hourly_wind_speed_ms)}m/s
        </span>
      </p>
      <div className="mt-2 overflow-x-auto [scrollbar-width:thin]">
        <table className="border-separate border-spacing-x-1.5 border-spacing-y-0.5 text-center tabular-nums">
          <thead>
            <tr className="text-caption text-muted">
              <th scope="col" className="sticky left-0 bg-surface">
                <span className="sr-only">{t("time")}</span>
              </th>
              {hours.map((hour, index) => (
                <th key={today.times[index]} scope="col" className="font-normal">
                  {hour}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <RowHead name={t("rowTemperature")}>
                <ThermometerIcon size={14} />
              </RowHead>
              {today.temperature_c.map((value, index) => (
                <td key={today.times[index]}>{decimal(value)}</td>
              ))}
            </tr>
            <tr>
              <RowHead name={t("rowPrecipitation")}>
                <RaindropIcon size={14} />
              </RowHead>
              {today.precipitation_mm.map((value, index) => {
                const shown = precipitation(value);
                return (
                  <td key={today.times[index]} className={cn(shown === "-" && `text-muted`)}>
                    {shown}
                  </td>
                );
              })}
            </tr>
            <tr>
              <RowHead name={t("rowWind")}>
                <WindIcon size={14} />
              </RowHead>
              {today.wind_speed_ms.map((value, index) => {
                const from = today.wind_direction_deg[index];
                return (
                  <td key={today.times[index]} className="whitespace-nowrap">
                    {from != null && (
                      <span
                        className={"inline-flex align-[-2px]"}
                        style={{ transform: `rotate(${downwindOnMapDeg(from, mapBearingDeg)}deg)` }}
                      >
                        <WindDirectionArrowIcon size={12} />
                      </span>
                    )}
                    {decimal(value)}
                  </td>
                );
              })}
            </tr>
          </tbody>
        </table>
      </div>
      {showsPreviousRun && (
        <Callout tone="warning" className="mt-1">
          {previousRunNotice(today.latest_run_end)}
        </Callout>
      )}
    </section>
  );
}
