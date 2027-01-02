// @vitest-environment node
/**
 * `features/conditions/WeatherPanel/forecastDay.ts`——気象庁の予報と格子点の値から、1日の図に並べる値を切り出す。
 *
 * ここで見ないもの: 図の描き方 → `WeatherPanel.test.tsx`。
 */
import { describe, expect, it } from "vitest";

import { jst } from "@/testing/jst";
import type { AreaForecast, GridPointHours } from "@/types/weather";

import { forecastDay, isNight, slotAt, windRange, type ForecastSlot } from "./forecastDay";

const NOW = jst("2026-09-24T22:40");
const TWILIGHT = { sunrise: "2026-09-24T05:30:00+09:00", sunset: "2026-09-24T17:45:00+09:00" };
const TOMORROW_TWILIGHT = { sunrise: "2026-09-25T05:30:00+09:00", sunset: "2026-09-25T17:45:00+09:00" };

const at = (time: string) => `2026-09-${time}:00+09:00`;
const slot = (start: string, end: string, overrides: Partial<ForecastSlot> = {}): ForecastSlot => ({
  start: at(start),
  end: at(end),
  weather: "clear",
  weather_label: "晴れ",
  wind_direction_deg: 180,
  wind_direction_label: "南",
  max_wind_from_ms: 6,
  max_wind_to_ms: 9,
  wind_hardness: "hard",
  ...overrides,
});

const FORECAST: AreaForecast = {
  reported_at: at("24T17:00"),
  slots: [slot("24T18:00", "24T21:00"), slot("24T21:00", "25T00:00"), slot("25T00:00", "25T03:00")],
  rain_chances: [{ start: at("24T18:00"), end: at("25T00:00"), percent: 20 }],
  advisories: [
    { label: "強風", start: at("24T18:00"), end: at("25T03:00") },
    { label: "雷", start: at("25T06:00"), end: at("25T09:00") },
    { label: "強風", start: at("25T12:00"), end: at("25T15:00") },
  ],
  valid_area: null,
};

const HOURS: GridPointHours = {
  distance_km: 1,
  bearing_deg: 0,
  times: ["2026-09-24T21:00", "2026-09-24T22:00", "2026-09-25T00:00", "2026-09-25T01:00"],
  temperature_c: [20, 19, 18, null],
  precipitation_mm: [3, 0, 0.4, 0],
  latest_run_end: "2026-09-26T00:00",
};

const today = () => forecastDay("today", NOW, HOURS, FORECAST, TWILIGHT);
const tomorrow = () => forecastDay("tomorrow", NOW, HOURS, FORECAST, TOMORROW_TWILIGHT);

describe("forecastDay", () => {
  it("今日は今の正時から24時までを、範囲の端で切って並べる", () => {
    const day = today();
    expect([day.from, day.to]).toEqual([22, 24]);
    expect(day.hours).toEqual([
      { at: 22, temperatureC: 19, precipitationMm: 0 },
      { at: 24, temperatureC: 18, precipitationMm: 0.4 },
    ]);
    expect(day.slots.map(({ from, to }) => [from, to])).toEqual([[22, 24]]);
    expect(day.chances).toEqual([{ from: 22, to: 24, percent: 20 }]);
    expect(day.advisories).toEqual([{ label: "強風", spans: [{ from: 22, to: 24 }] }]);
    expect(day.nights).toEqual([{ from: 22, to: 24 }]);
  });

  it("明日は0時から24時までを並べ、同じ種別の注意報級の時間帯は1行にまとめる", () => {
    const day = tomorrow();
    expect([day.from, day.to]).toEqual([0, 24]);
    expect(day.hours.map(({ at }) => at)).toEqual([0, 1]);
    expect(day.advisories).toEqual([
      {
        label: "強風",
        spans: [
          { from: 0, to: 3 },
          { from: 12, to: 15 },
        ],
      },
      { label: "雷", spans: [{ from: 6, to: 9 }] },
    ]);
    expect(day.nights).toEqual([
      { from: 0, to: 5.5 },
      { from: 17.75, to: 24 },
    ]);
    expect([5, 6, 18].map((hour) => isNight(day, hour))).toEqual([true, false, true]);
  });

  it("どの値もまだ無ければ、横軸の範囲だけを返す", () => {
    expect(forecastDay("today", NOW, null, null, null)).toEqual({
      from: 22,
      to: 24,
      hours: [],
      slots: [],
      chances: [],
      advisories: [],
      nights: [],
    });
  });
});

it("時刻の予報はその時刻を含む3時間のもので、24時は最後の3時間のもの", () => {
  const day = tomorrow();
  expect(slotAt(day, 2)?.start).toBe(at("25T00:00"));
  expect(slotAt(day, 3)).toBeNull();
  expect(slotAt(today(), 24)?.start).toBe(at("24T21:00"));
});

it("最大風速の段は、上の端が無ければ下の端だけを書く", () => {
  expect(windRange(slot("24T18:00", "24T21:00"))).toBe("6〜9");
  expect(windRange(slot("24T18:00", "24T21:00", { max_wind_from_ms: 20, max_wind_to_ms: null }))).toBe("20〜");
});
