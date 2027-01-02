"use client";

import { useTranslations } from "next-intl";
import { Fragment, useState, type ReactNode, type RefObject } from "react";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { HeaderStat, StatValue, WindValue, type HeaderWind } from "@/components/HeaderStat/HeaderStat";
import { RaindropIcon, ThermometerIcon, WindIcon } from "@/components/ui/icons/lucideIcons";
import { NotFetchedMark } from "@/features/conditions/NotFetchedMark/NotFetchedMark";
import { Button } from "@/components/ui/Button/Button";
import type { AmedasObservation } from "@/types/weather";
import { getAmedasWeatherDisplay } from "./amedasWeatherIcon";
import WeatherDetail, { type WeatherDetailProps } from "./WeatherDetail";

interface WeatherPanelProps extends Omit<WeatherDetailProps, "amedas"> {
  amedas: AmedasObservation | null;
  error: string | null;
  /** 走行中の帯に出す形。風だけを見せ、止まっている間に開いたものは、動き出したら（`moving`が立ったら）閉じる。走っていなければnull。 */
  riding: { moving: boolean } | null;
  /** 中身を開く位置を決める帯。押す所の位置は走行の前と後で違うので、帯の下の同じ所に開く。 */
  barRef: RefObject<HTMLElement | null>;
}

// 常設ヘッダーのバーは数値予報モデルの計算値ではなく最寄りアメダス観測所の実測値のみで構成する。予報と計算値は、押すと開く
// 中身（`WeatherDetail`）にだけ出す。390pxの幅ではヘッダーに足す余地が無く、バーへ並べると右の警報のバッジが画面の外へ押し出される。
/** 観測の風。速さと向きのどちらかが欠けていればnull。 */
function observedWind(amedas: AmedasObservation): HeaderWind | null {
  if (amedas.wind_speed_ms === null || amedas.wind_direction === null) return null;
  return {
    directionDeg: amedas.wind_direction.deg,
    directionLabel: amedas.wind_direction.label,
    speedMs: amedas.wind_speed_ms,
  };
}

function isCurrentlyDay(twilight: AmedasObservation["twilight"]): boolean {
  if (twilight === null) return true;
  const now = Date.now();
  return now >= new Date(twilight.sunrise).getTime() && now < new Date(twilight.sunset).getTime();
}

function Divider() {
  return <span className="w-px flex-shrink-0 self-stretch bg-border" aria-hidden="true" />;
}

/** 天気の帯（走行中は風だけ）と、押すと開く今の観測値・今日と明日の天気。 */
export default function WeatherPanel({ amedas, error, riding, barRef, onShowRainRadar, ...detail }: WeatherPanelProps) {
  const t = useTranslations("conditions.weather");
  const [open, setOpen] = useState(false);
  const [openedMoving, setOpenedMoving] = useState(false);
  const moving = riding?.moving ?? false;
  const [wasMoving, setWasMoving] = useState(moving);
  if (moving !== wasMoving) {
    setWasMoving(moving);
    if (moving && !openedMoving) setOpen(false);
  }
  // 手元に観測値があるなら、直近の取り直しが失敗していてもそちらを出す（失敗の文言で
  // 値を置き換えない）。取得は一定間隔で続くため、回復すれば表示も戻る。
  if (!amedas) {
    // 値も失敗もまだ無い間（最初の読み込み中）は、何も出さずに値を待つ（上部の帯には値とアイコンだけを置く）。
    // 失敗は「無い」と断定せず、警報と同じ「未取得」の印で出す。走行中の帯には、走りの数字のほかを足さない。
    if (error && riding === null) {
      return (
        <NotFetchedMark label={(mark) => t("failedLabel", { mark })} usage={t("failedMarkUsage")}>
          <p className="text-body">{t("failedUsage", { error })}</p>
        </NotFetchedMark>
      );
    }
    return null;
  }

  const temperature = amedas.temperature_c != null ? amedas.temperature_c.toFixed(1) : "-";
  const wind = observedWind(amedas);

  const weatherDisplay = getAmedasWeatherDisplay(amedas.weather_code, isCurrentlyDay(amedas.twilight));

  const windStat =
    wind === null ? null : (
      <HeaderStat>
        <WindValue wind={wind} mapBearingDeg={detail.mapBearingDeg} />
      </HeaderStat>
    );
  const stats: ReactNode[] =
    riding !== null
      ? [
          // 風の向きが無くても（静穏・欠測）、押して開く所は残す。
          windStat ?? (
            <HeaderStat>
              <WindIcon size={16} />
              <span className="sr-only">{t("stat", { term: t("wind") })}</span>
              <StatValue unit="m/s">{amedas.wind_speed_ms?.toFixed(1) ?? "—"}</StatValue>
            </HeaderStat>
          ),
        ]
      : [
          <HeaderStat key="temperature">
            <ThermometerIcon size={16} />
            <span className="sr-only">{t("stat", { term: t("temperature") })}</span>
            <StatValue unit="℃">{temperature}</StatValue>
          </HeaderStat>,
          windStat,
          amedas.precipitation_10min_mm !== null && (
            <HeaderStat key="precipitation">
              <RaindropIcon size={16} />
              <span className="sr-only">{t("stat", { term: t("precipitation") })}</span>
              <StatValue unit="mm">{amedas.precipitation_10min_mm.toFixed(1)}</StatValue>
            </HeaderStat>
          ),
          weatherDisplay !== null && (
            <HeaderStat key="weather">
              <weatherDisplay.Icon size={16} />
              <span className="sr-only">
                {t("stat", { term: t("weather") })}
                {weatherDisplay.label}
              </span>
            </HeaderStat>
          ),
        ].filter(Boolean);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setOpenedMoving(moving);
      }}
    >
      <PopoverAnchor virtualRef={barRef as RefObject<HTMLElement>} />
      <PopoverTrigger asChild>
        <Button variant="ghost" size="bare" className="min-w-0 rounded-sm" usage={t("usage")}>
          {/* アイコン+数値だけを1行に並べる（はみ出した分は横へ流し、ヘッダーを2行にしない）。ボタンの中に置くのでdivでなくspan。 */}
          <span className="flex flex-nowrap items-center gap-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden text-foreground">
            {stats.map((stat, index) => (
              <Fragment key={index}>
                {index > 0 && <Divider />}
                {stat}
              </Fragment>
            ))}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        layer="header"
        scroll
        className="max-w-[calc(100vw-2*var(--space-2))]"
        side="bottom"
        align="start"
      >
        <WeatherDetail
          {...detail}
          amedas={amedas}
          onShowRainRadar={() => {
            setOpen(false);
            onShowRainRadar();
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
