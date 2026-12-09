"use client";

import { useTranslations } from "next-intl";
import { Fragment, type ReactNode } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { HeaderStat, StatValue, WindValue } from "@/components/HeaderStat/HeaderStat";
import { NotFetchedIcon, RaindropIcon, ThermometerIcon } from "@/components/ui/icons/lucideIcons";
import { Button } from "@/components/ui/Button/Button";
import { formatJstHourMinute } from "@/lib/time";
import { cn } from "@/lib/cn";
import type { AmedasObservation, GridPointToday as GridPointTodayValues } from "@/types/weather";
import { observedWind } from "../observedWind";
import { getAmedasWeatherDisplay } from "./amedasWeatherIcon";
import GridPointToday from "./GridPointToday";
import { textVariants, typeRole } from "@/components/ui/Text/Text";

interface WeatherPanelProps {
  amedas: AmedasObservation | null;
  error: string | null;
  /** 最寄りの格子点の今日の値と、その取得の失敗。押すと開くパネルの中にだけ出す。 */
  today: GridPointTodayValues | null;
  todayError: string | null;
  /** 地図の向き（地図の上が真北から時計回りに何度か）。風の矢印をこの分だけ戻し、地図の上の向きに合わせる。 */
  mapBearingDeg: number;
}

// 常設ヘッダーのバーは数値予報モデルの計算値ではなく最寄りアメダス観測所の実測値のみで構成する。モデルの値は、押すと開く
// パネルの中に最寄りの格子点の値として出す。
//
// 日の出/日没は1日1個の値のため、バーには並べず、押すと開くパネルにだけ出す——バーは走行中に何度も見る瞬間値だけに
// 絞る。日の出/日没は観測ではなく地点の天文計算の値なので、観測の表とは分けて置く。
//
// 観測であること・観測所名・観測の時刻と、数値ごとの意味は、バーを押すと開くパネルに出す。390pxの幅ではヘッダーに
// 足す余地が無く、バーへ並べると右の警報のバッジが画面の外へ押し出される。
/** 日の出・日没の時刻（JST）。壊れた値は「--:--」にして行ごと落とさない。 */
function formatClockTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "--:--";
  return formatJstHourMinute(date);
}

function isCurrentlyDay(twilight: AmedasObservation["twilight"]): boolean {
  if (twilight === null) return true;
  const now = Date.now();
  return now >= new Date(twilight.sunrise).getTime() && now < new Date(twilight.sunset).getTime();
}

function Divider() {
  return <span className="w-px flex-shrink-0 self-stretch bg-[var(--color-border)]" aria-hidden="true" />;
}

export default function WeatherPanel({ amedas, error, today, todayError, mapBearingDeg }: WeatherPanelProps) {
  const t = useTranslations("conditions.weather");
  const tAll = useTranslations();
  // 手元に観測値があるなら、直近の取り直しが失敗していてもそちらを出す（失敗の文言で
  // 値を置き換えない）。取得は一定間隔で続くため、回復すれば表示も戻る。
  if (!amedas) {
    // 値も失敗もまだ無い間（最初の読み込み中）は、何も出さずに値を待つ（上部の帯には値とアイコンだけを置く）。
    // 失敗は「無い」と断定せず取得できなかったことだけを短い文字の印で出し、原因の詳細はタップで開く（警報の「未取得」の印と同じ形）。
    if (error) {
      const mark = tAll("conditions.warning.notFetchedMark");
      return (
        <Popover>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              className="text-[var(--color-danger-text)]"
              aria-label={t("failedLabel", { mark })}
              usage={t("failedMarkUsage")}
            >
              <NotFetchedIcon size={18} />
              {mark}
            </Button>
          </PopoverTrigger>
          <PopoverContent
            layer="header"
            className="w-72 max-w-[calc(100vw-2*var(--space-3))]"
            side="bottom"
            align="start"
          >
            <p className={typeRole.body}>{t("failedUsage", { error })}</p>
          </PopoverContent>
        </Popover>
      );
    }
    return null;
  }

  const temperature = amedas.temperature_c != null ? amedas.temperature_c.toFixed(1) : "-";
  const wind = observedWind(amedas);

  const weatherDisplay = getAmedasWeatherDisplay(amedas.weather_code, isCurrentlyDay(amedas.twilight));

  const items: { term: string; value: string; stat: ReactNode }[] = [
    {
      term: t("temperature"),
      value:
        `${temperature}℃` +
        (amedas.apparent_temperature_c != null
          ? t("apparent", { value: amedas.apparent_temperature_c.toFixed(1) })
          : ""),
      stat: (
        <>
          <ThermometerIcon size={16} />
          <span className="sr-only">{t("stat", { term: t("temperature") })}</span>
          <StatValue unit="℃">{temperature}</StatValue>
        </>
      ),
    },
    ...(wind
      ? [
          {
            term: t("wind"),
            value: t("windValue", { direction: wind.directionLabel, speed: wind.speedMs.toFixed(1) }),
            stat: <WindValue wind={wind} mapBearingDeg={mapBearingDeg} />,
          },
        ]
      : []),
    ...(amedas.precipitation_10min_mm != null
      ? [
          {
            term: t("precipitation"),
            value: t("precipitationValue", { value: amedas.precipitation_10min_mm.toFixed(1) }),
            stat: (
              <>
                <RaindropIcon size={16} />
                <span className="sr-only">{t("stat", { term: t("precipitation") })}</span>
                <StatValue unit="mm">{amedas.precipitation_10min_mm.toFixed(1)}</StatValue>
              </>
            ),
          },
        ]
      : []),
    ...(weatherDisplay != null
      ? [
          {
            term: t("weather"),
            value: weatherDisplay.label,
            stat: (
              <>
                <weatherDisplay.Icon size={16} />
                <span className="sr-only">
                  {t("stat", { term: t("weather") })}
                  {weatherDisplay.label}
                </span>
              </>
            ),
          },
        ]
      : []),
  ];

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="bare" className="min-w-0 rounded-sm" usage={t("usage")}>
          {/* 気温・風向風速・降水量・天気アイコンをアイコン+数値だけの統計チップとして1行に並べる
              （はみ出した分は横へ流し、ヘッダーを2行にしない）。ボタンの中に置くのでdivでなくspan。 */}
          <span className="flex flex-nowrap items-center gap-2 overflow-x-auto text-[var(--foreground)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {items.map(({ term, stat }, index) => (
              <Fragment key={term}>
                {index > 0 && <Divider />}
                <HeaderStat>{stat}</HeaderStat>
              </Fragment>
            ))}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent layer="header" className="w-72 max-w-[calc(100vw-2*var(--space-3))]" side="bottom" align="start">
        <p className={cn(textVariants({ variant: "note" }), "font-bold tracking-wide")}>{t("amedas")}</p>
        <p className={cn(typeRole.body, "font-semibold")}>
          {amedas.station_name}
          <span className="ml-2 tabular-nums">{formatJstHourMinute(new Date(amedas.observed_at))}</span>
        </p>
        <dl className={cn(typeRole.body, "mt-1 grid grid-cols-[auto_1fr] gap-x-3")}>
          {items.map(({ term, value }) => (
            <div key={term} className="contents">
              <dt className="text-[var(--color-muted)]">{term}</dt>
              <dd className="m-0 tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        <p className={cn(textVariants({ variant: "note" }), "mt-1")}>{t("amedasNote")}</p>
        {amedas.twilight !== null && (
          <dl
            className={cn(
              typeRole.body,
              "mt-2 grid grid-cols-[auto_1fr] gap-x-3 border-t border-[var(--color-border)] pt-2",
            )}
          >
            <dt className="text-[var(--color-muted)]">{t("twilight")}</dt>
            <dd className="m-0 tabular-nums">
              {formatClockTime(amedas.twilight.sunrise)}〜{formatClockTime(amedas.twilight.sunset)}
            </dd>
          </dl>
        )}
        <GridPointToday today={today} error={todayError} mapBearingDeg={mapBearingDeg} />
      </PopoverContent>
    </Popover>
  );
}
