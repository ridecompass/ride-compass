import { HOUR_MS } from "@/lib/duration";
import { parseJstLocalValue, toJstLocalValue } from "@/lib/time";
import type { AreaForecast, GridPointHours, Twilight } from "@/types/weather";

/** 図の横軸の位置。その日の0時（日本時間）からの時間で、日の終わりは24。 */
type DayHour = number;

interface Span {
  from: DayHour;
  to: DayHour;
}

export type ForecastSlot = AreaForecast["slots"][number];

/** 1日の図に並べる値。どれも横軸の範囲（`from`〜`to`）に入る分だけを持ち、範囲をまたぐものは範囲の端で切る。 */
export interface ForecastDay extends Span {
  /** 1時間ごとの気温と、その時刻までの1時間の降水量。 */
  hours: { at: DayHour; temperatureC: number | null; precipitationMm: number | null }[];
  slots: (Span & { slot: ForecastSlot })[];
  chances: (Span & { percent: number })[];
  /** 注意報級の時間帯。種別ごとに1行。 */
  advisories: { label: string; spans: Span[] }[];
  /** 日の出の前と日没の後。 */
  nights: Span[];
}

export type DayChoice = "today" | "tomorrow";

const DAY_HOURS = 24;

/** 気象庁の予報と格子点の値から、1日の図に並べる値を切り出す。今日は今の正時から、明日は0時から並べる。 */
export function forecastDay(
  day: DayChoice,
  now: Date,
  hours: GridPointHours | null,
  forecast: AreaForecast | null,
  twilight: Twilight | null,
): ForecastDay {
  const todayStartMs = parseJstLocalValue(`${toJstLocalValue(now).slice(0, 10)}T00:00`).getTime();
  const startMs = todayStartMs + (day === "today" ? 0 : DAY_HOURS * HOUR_MS);
  const hourOf = (time: Date | string): DayHour => (new Date(time).getTime() - startMs) / HOUR_MS;
  const from = day === "today" ? Math.floor(hourOf(now)) : 0;
  const to = DAY_HOURS;
  const clip = (start: DayHour, end: DayHour): Span[] => {
    const span = { from: Math.max(start, from), to: Math.min(end, to) };
    return span.from < span.to ? [span] : [];
  };
  const clipTimes = ({ start, end }: { start: string; end: string }) => clip(hourOf(start), hourOf(end));

  const advisories = new Map<string, Span[]>();
  for (const advisory of forecast?.advisories ?? []) {
    const spans = clipTimes(advisory);
    if (spans.length > 0) advisories.set(advisory.label, [...(advisories.get(advisory.label) ?? []), ...spans]);
  }
  return {
    from,
    to,
    hours: (hours?.times ?? [])
      .map((time, index) => ({
        at: hourOf(parseJstLocalValue(time)),
        temperatureC: hours!.temperature_c[index],
        precipitationMm: hours!.precipitation_mm[index],
      }))
      .filter(({ at }) => at >= from && at <= to),
    slots: (forecast?.slots ?? []).flatMap((slot) => clipTimes(slot).map((span) => ({ ...span, slot }))),
    chances: (forecast?.rain_chances ?? []).flatMap((chance) =>
      clipTimes(chance).map((span) => ({ ...span, percent: chance.percent })),
    ),
    advisories: [...advisories].map(([label, spans]) => ({ label, spans })),
    nights: twilight === null ? [] : [...clip(from, hourOf(twilight.sunrise)), ...clip(hourOf(twilight.sunset), to)],
  };
}

/** その時刻を含む予報の3時間。日の終わり（24時）は、最後の3時間に入れる。 */
export function slotAt(day: ForecastDay, at: DayHour): ForecastSlot | null {
  return day.slots.find(({ from, to }) => at >= from && (at < to || (at === to && to === day.to)))?.slot ?? null;
}

/** 最大風速の段。「6〜9」、上の端の無い段は「20〜」。 */
export function windRange({ max_wind_from_ms: from, max_wind_to_ms: to }: ForecastSlot): string {
  return `${from}〜${to ?? ""}`;
}

export function isNight(day: ForecastDay, at: DayHour): boolean {
  return day.nights.some(({ from, to }) => at >= from && at < to);
}
