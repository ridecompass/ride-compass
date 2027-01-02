"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import DebugConsole from "@/components/DebugConsole/DebugConsole";
import HeaderMenu from "@/components/HeaderMenu/HeaderMenu";
import WarningBadgeList from "@/features/conditions/WarningBadge/WarningBadge";
import WeatherPanel from "@/features/conditions/WeatherPanel/WeatherPanel";
import { useWeatherConditions, type WarningRoute } from "@/features/conditions/useWeatherConditions";
import RideBar from "@/features/ride/RideBar/RideBar";
import { isMoving } from "@/features/ride/rideFix";
import type { RideRemaining } from "@/features/ride/rideRemaining";
import { clientConfigFetchFailure, useClientConfig } from "@/hooks/useClientConfig";
import { costAxisCatalogFetchFailure, useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { useCramped } from "@/hooks/useCramped";
import { useDebugEnabled } from "@/hooks/useDebugLog";
import { cn } from "@/lib/cn";
import { observeLongFrames } from "@/lib/longFrameLog";
import type { Coordinates } from "@/types/route";
import type { FetchFailure } from "@/types/fetchFailure";

interface HomeHeaderProps {
  /** 走行モードの間の走りの数字。走っていなければ null（観測のバーとメニューを出す）。 */
  ride: { remaining: RideRemaining | null; offRoute: boolean; speedKmh: number | null } | null;
  location: Coordinates;
  originLocated: boolean;
  /** 走行モードの間に受けた現在地。走っていなければ null。 */
  ridingAt: Coordinates | null;
  /** 選んだルート（通る時刻の雷の見込みを読む）。選んでいなければ null。 */
  warningRoute: WarningRoute | null;
  locationFailure: FetchFailure | null;
  mapBearingDeg: number;
  /** 地図に雨雲を出す。 */
  onShowRainRadar: () => void;
  onRedrawMap: () => void;
  onStartUsageGuide: () => void;
  onShowIntro: () => void;
}

/** 常設のヘッダー（走行中は走りの帯）と、その下に開く開発者向けのログ。 */
export default function HomeHeader({
  ride,
  location,
  originLocated,
  ridingAt,
  warningRoute,
  locationFailure,
  mapBearingDeg,
  onShowRainRadar,
  onRedrawMap,
  onStartUsageGuide,
  onShowIntro,
}: HomeHeaderProps) {
  const debugEnabled = useDebugEnabled();
  const headerRef = useRef<HTMLElement>(null);
  const crampedRef = useCramped<HTMLElement>();
  const rowRef = useCallback(
    (row: HTMLElement | null) => {
      headerRef.current = row;
      return crampedRef(row);
    },
    [crampedRef],
  );
  const [debugConsoleOpen, setDebugConsoleOpen] = useState(false);
  // デバッグモードの間は、画面を止めた長いコマをデバッグログへ出す（重さの原因を利用者の端末で測る）。
  useEffect(() => (debugEnabled ? observeLongFrames() : undefined), [debugEnabled]);

  // 最寄りの実測・警報の類（位置が分かってから、位置が変わるたびに取る。仮の地点では取らない）。
  const conditions = useWeatherConditions(location, originLocated, ridingAt, warningRoute);
  const { warningBadgeItems, warningFetchFailures } = conditions;
  const clientConfigFailure = clientConfigFetchFailure(useClientConfig());
  const costAxisCatalogFailure = costAxisCatalogFetchFailure(useCostAxisCatalog());
  const headerFetchFailures = useMemo(
    () => [
      ...(locationFailure ? [locationFailure] : []),
      ...warningFetchFailures,
      ...(clientConfigFailure ? [clientConfigFailure] : []),
      ...(costAxisCatalogFailure ? [costAxisCatalogFailure] : []),
    ],
    [locationFailure, warningFetchFailures, clientConfigFailure, costAxisCatalogFailure],
  );

  const weather = (
    <WeatherPanel
      amedas={conditions.amedas}
      error={conditions.amedasError}
      hours={conditions.gridPointHours}
      hoursError={conditions.gridPointHoursError}
      forecast={conditions.areaForecast}
      forecastError={conditions.areaForecastError}
      mapBearingDeg={mapBearingDeg}
      riding={ride === null ? null : { moving: isMoving(ride.speedKmh) }}
      barRef={headerRef}
      onShowRainRadar={onShowRainRadar}
    />
  );

  return (
    <>
      {/* 走行中の上の帯は案内の知らせなので、知らせの面と下の線で描く。走りの数字はどれも隠さず、収まらない間は警報の文字と数字の
          単位を省く（`group/fit`）。 */}
      <header
        ref={rowRef}
        className={cn(
          "flex flex-shrink-0 flex-nowrap items-center gap-2 overflow-x-auto px-3 py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
          ride !== null ? "group/fit border-b border-notice-edge bg-notice" : "border-b border-border bg-surface",
        )}
      >
        {ride !== null ? (
          <RideBar remaining={ride.remaining} offRoute={ride.offRoute} speedKmh={ride.speedKmh}>
            {weather}
          </RideBar>
        ) : (
          // 観測のバーは左端に固定して常に見せる。入り切らないときに隠れるのは警報の側。
          <div className="left-0 flex flex-shrink-0 items-center gap-2 sticky z-1 bg-surface">{weather}</div>
        )}
        <div className="ml-auto flex flex-shrink-0 items-center gap-2">
          <WarningBadgeList items={warningBadgeItems} failures={headerFetchFailures} />
          {ride === null && (
            <div className="right-0 flex items-center sticky z-1 bg-surface">
              <HeaderMenu
                debugEnabled={debugEnabled}
                debugConsoleOpen={debugConsoleOpen}
                onToggleDebugConsole={() => setDebugConsoleOpen((v) => !v)}
                onStartUsageGuide={onStartUsageGuide}
                onShowIntro={onShowIntro}
                onRedrawMap={onRedrawMap}
              />
            </div>
          )}
        </div>
      </header>
      <DebugConsole open={debugConsoleOpen} onClose={() => setDebugConsoleOpen(false)} />
    </>
  );
}
