import { useTranslations } from "next-intl";
import type { KeyboardEvent, PointerEvent, ReactNode } from "react";

import type { MapIconComponent } from "@/components/ui/icons/icons";
import {
  CloudIcon,
  MoonIcon,
  RainCloudIcon,
  RaindropIcon,
  SleetCloudIcon,
  SnowCloudIcon,
  SunIcon,
  ThermometerIcon,
  WarningTriangleIcon,
  WindIcon,
} from "@/components/ui/icons/lucideIcons";
import { downwindOnMapDeg } from "@/lib/cardinalLabel";
import { cn } from "@/lib/cn";
import { vocabulary } from "@/types/generated/vocabulary";
import weatherScales from "@/types/generated/weather-scales.json";

import { isNight, windRange, type ForecastDay, type ForecastSlot } from "./forecastDay";

// 図の寸法（px。幅の足りる画面では、座標がそのまま画面のpx）。左端に行の絵を置き、その右に時刻の横軸を引く。
const WIDTH = 330;
const AXIS_LEFT = 20;
const TICK_BASELINE = 11;
const GRID_TOP = 15;
const WEATHER_TOP = 18;
const WEATHER_ICON = 16;
const TEMPERATURE_HIGH = 54;
const TEMPERATURE_LOW = 72;
const CHANCE_BASELINE = 94;
const RAIN_BOTTOM = 126;
const RAIN_HEIGHT = 15;
/** 一番多い1時間の降水量がこれより少なければ、棒をこの量に対する高さで描く（わずかな雨を、強い雨と同じ高さに見せない）。 */
const RAIN_FULL_MM = 1.2;
const WIND_TOP = 134;
const WIND_HEIGHT = 21;
const ADVISORY_TOP = 162;
const ADVISORY_ROW = 20;
const ADVISORY_HEIGHT = 16;
const ROW_ICON = 14;
const TICK_HOURS = 3;

const TEXT_PX = 11;
/** 数字・英字と、それより広い字（かな・漢字・「〜」・「%」）の幅の、字の大きさに対する見積もり。図の中の字が場所に収まるかを決める。 */
const NARROW_EM = 0.6;
function textWidth(text: string): number {
  return [...text].reduce((sum, char) => sum + (/[0-9.]/.test(char) ? NARROW_EM : 1), 0) * TEXT_PX;
}

const WEATHER_ICONS: Record<ForecastSlot["weather"], { Icon: MapIconComponent; className: string }> = {
  clear: { Icon: SunIcon, className: "text-warning" },
  cloudy: { Icon: CloudIcon, className: "text-muted" },
  rain: { Icon: RainCloudIcon, className: "text-accent-text" },
  rain_or_snow: { Icon: SleetCloudIcon, className: "text-accent-text" },
  snow: { Icon: SnowCloudIcon, className: "text-accent-text" },
};
const NIGHT_CLEAR = { Icon: MoonIcon, className: "text-muted" };

const WIND_COLORS: Record<ForecastSlot["wind_hardness"], { band: string; opacity: number; arrow: string }> = {
  none: { band: "fill-foreground", opacity: 0.07, arrow: "stroke-muted" },
  hard: { band: "fill-wind-hard", opacity: 0.2, arrow: "stroke-wind-hard" },
  severe: { band: "fill-wind-severe", opacity: 0.2, arrow: "stroke-wind-severe" },
};
const ADVISORY_COLOR = vocabulary.warningBadge.jma[0].color;

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

interface ForecastChartProps {
  day: ForecastDay;
  /** 地図の向き。風の矢印を地図の上の向きに合わせる。 */
  mapBearingDeg: number;
  /** 選んだ時刻（`day.hours`の`at`）。選んでいなければnull。 */
  selected: number | null;
  onSelect: (at: number) => void;
  /** 選んだ時刻の値の文。 */
  selectedText: string | undefined;
}

/** 1日の天気を、1本の時刻の横軸に重ねた図。触れた所に一番近い時刻を選ぶ。 */
export default function ForecastChart({ day, mapBearingDeg, selected, onSelect, selectedText }: ForecastChartProps) {
  const t = useTranslations("conditions.forecast");
  const height = ADVISORY_TOP + ADVISORY_ROW * day.advisories.length;
  const x = (at: number) => AXIS_LEFT + ((at - day.from) / (day.to - day.from)) * (WIDTH - AXIS_LEFT);
  /** 範囲の真ん中に置く字の横の位置。図の端からはみ出さない所へ寄せる。 */
  const textX = (center: number, text: string) =>
    clamp(center, AXIS_LEFT + textWidth(text) / 2, WIDTH - textWidth(text) / 2);

  const temperatures = day.hours.flatMap(({ at, temperatureC }) =>
    temperatureC === null ? [] : [{ at, temperatureC }],
  );
  const low = temperatures.reduce(
    (best, hour) => (hour.temperatureC < best.temperatureC ? hour : best),
    temperatures[0],
  );
  const high = temperatures.reduce(
    (best, hour) => (hour.temperatureC > best.temperatureC ? hour : best),
    temperatures[0],
  );
  const temperatureY = (value: number) =>
    high.temperatureC === low.temperatureC
      ? TEMPERATURE_LOW
      : TEMPERATURE_LOW -
        ((value - low.temperatureC) / (high.temperatureC - low.temperatureC)) * (TEMPERATURE_LOW - TEMPERATURE_HIGH);
  // 値の欠けた時刻で線を切る。
  const temperaturePath = day.hours
    .map(({ at, temperatureC }, index) => {
      if (temperatureC === null) return "";
      const joined = index > 0 && day.hours[index - 1].temperatureC !== null;
      return `${joined ? "L" : "M"}${x(at)} ${temperatureY(temperatureC)}`;
    })
    .join("");

  // 降水量はその時刻までの1時間の量なので、棒は前の時刻からその時刻までの間に立てる。
  const rains = day.hours.flatMap(({ at, precipitationMm }) =>
    at > day.from && precipitationMm !== null && precipitationMm >= weatherScales.precipitation_none_below_mm
      ? [{ at, mm: precipitationMm }]
      : [],
  );
  const wettest = rains.reduce((best, rain) => (rain.mm > best.mm ? rain : best), rains[0]);
  const rainHeight = (mm: number) => (mm / Math.max(wettest.mm, RAIN_FULL_MM)) * RAIN_HEIGHT;

  const wholeHours = Array.from({ length: day.to - day.from }, (_, index) => day.from + index);
  const everyThird = wholeHours.filter((hour) => hour % TICK_HOURS === 0);
  const ticks = everyThird.length > 0 ? everyThird : [day.from];
  const chosenIndex = day.hours.findIndex(({ at }) => at === selected);
  const chosen = day.hours[chosenIndex];

  function selectAt(event: PointerEvent<SVGSVGElement>) {
    if (day.hours.length === 0) return;
    // 幅の狭い画面では図を縮めて描くので、画面のpxを図の座標へ直す。
    const box = event.currentTarget.getBoundingClientRect();
    const touched = ((event.clientX - box.left) / box.width) * WIDTH;
    const distances = day.hours.map(({ at }) => Math.abs(x(at) - touched));
    onSelect(day.hours[distances.indexOf(Math.min(...distances))].at);
  }
  function step(event: KeyboardEvent) {
    const by = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (by === undefined || day.hours.length === 0) return;
    event.preventDefault();
    onSelect(day.hours[chosen === undefined ? 0 : clamp(chosenIndex + by, 0, day.hours.length - 1)].at);
  }

  return (
    <svg
      role="slider"
      tabIndex={0}
      aria-label={t("chart")}
      data-usage={t("chartUsage")}
      aria-valuemin={0}
      aria-valuemax={Math.max(day.hours.length - 1, 0)}
      aria-valuenow={Math.max(chosenIndex, 0)}
      aria-valuetext={selectedText}
      width={WIDTH}
      height={height}
      viewBox={`0 0 ${WIDTH} ${height}`}
      className="block h-auto max-w-full cursor-pointer touch-pan-y tabular-nums select-none"
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture?.(event.pointerId);
        selectAt(event);
      }}
      onPointerMove={(event) => {
        if (event.buttons !== 0) selectAt(event);
      }}
      // 指で触れた所に、キーボードで選ぶときの枠を出さない。
      onMouseDown={(event) => event.preventDefault()}
      onKeyDown={step}
    >
      {day.nights.map(({ from, to }) => (
        <rect
          key={from}
          data-night=""
          x={x(from)}
          width={x(to) - x(from)}
          height={height - 1}
          className="fill-accent"
          opacity={0.12}
        />
      ))}
      {ticks.map((hour) => (
        <g key={hour}>
          <line x1={x(hour)} x2={x(hour)} y1={GRID_TOP} y2={height - 1} className="stroke-foreground" opacity={0.07} />
          <ChartText x={textX(x(hour), String(hour))} y={TICK_BASELINE} className="fill-muted">
            {hour}
          </ChartText>
        </g>
      ))}

      {day.slots.map(({ from, to, slot }) => {
        const middle = (from + to) / 2;
        const { Icon, className } =
          slot.weather === "clear" && isNight(day, middle) ? NIGHT_CLEAR : WEATHER_ICONS[slot.weather];
        return (
          <g
            key={slot.start}
            role="img"
            aria-label={slot.weather_label}
            className={className}
            transform={`translate(${x(middle) - WEATHER_ICON / 2} ${WEATHER_TOP})`}
          >
            <Icon size={WEATHER_ICON} />
          </g>
        );
      })}

      {temperatures.length > 0 && (
        <>
          <path
            d={temperaturePath}
            fill="none"
            className="stroke-danger"
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          {(high.temperatureC === low.temperatureC ? [high] : [high, low]).map(({ at, temperatureC }) => {
            const text = `${temperatureC.toFixed(1)}°`;
            return (
              <g key={at}>
                <circle
                  cx={x(at)}
                  cy={temperatureY(temperatureC)}
                  r={3}
                  className="fill-danger stroke-window"
                  strokeWidth={1.5}
                />
                <ChartText x={textX(x(at), text)} y={temperatureY(temperatureC) - 6} strong>
                  {text}
                </ChartText>
              </g>
            );
          })}
        </>
      )}

      {day.chances.map(({ from, to, percent }) => {
        const text = t("chance", { percent: String(percent) });
        return (
          textWidth(text) <= x(to) - x(from) && (
            <ChartText key={from} x={(x(from) + x(to)) / 2} y={CHANCE_BASELINE}>
              {text}
            </ChartText>
          )
        );
      })}
      <line x1={AXIS_LEFT} x2={WIDTH} y1={RAIN_BOTTOM} y2={RAIN_BOTTOM} className="stroke-foreground" opacity={0.18} />
      {rains.map(({ at, mm }) => (
        <rect
          key={at}
          data-rain=""
          x={x(at - 1) + 1}
          width={x(at) - x(at - 1) - 2}
          y={RAIN_BOTTOM - rainHeight(mm)}
          height={rainHeight(mm)}
          rx={2}
          className="fill-accent"
        />
      ))}
      {rains.length > 0 && (
        <ChartText
          x={textX(x(wettest.at - 0.5), t("precipitation", { value: wettest.mm.toFixed(1) }))}
          y={RAIN_BOTTOM - rainHeight(wettest.mm) - 3}
        >
          {t("precipitation", { value: wettest.mm.toFixed(1) })}
        </ChartText>
      )}

      {day.slots.map(({ from, to, slot }) => (
        <WindBand
          key={slot.start}
          left={x(from) + 1}
          width={x(to) - x(from) - 2}
          slot={slot}
          mapBearingDeg={mapBearingDeg}
        />
      ))}

      {day.advisories.map(({ label, spans }, row) => (
        <AdvisoryRow
          key={label}
          top={ADVISORY_TOP + row * ADVISORY_ROW}
          label={label}
          spans={spans.map(({ from, to }) => ({ left: x(from), right: x(to) }))}
        />
      ))}

      <g className="text-muted">
        <RowIcon Icon={ThermometerIcon} top={TEMPERATURE_HIGH + 2} />
        <RowIcon Icon={RaindropIcon} top={CHANCE_BASELINE + 10} />
        <RowIcon Icon={WindIcon} top={WIND_TOP + 4} />
        {day.advisories.map(({ label }, row) => (
          <RowIcon key={label} Icon={WarningTriangleIcon} top={ADVISORY_TOP + row * ADVISORY_ROW + 1} />
        ))}
      </g>

      {chosen !== undefined && (
        <g data-chosen="">
          <line
            x1={x(chosen.at)}
            x2={x(chosen.at)}
            y1={GRID_TOP}
            y2={height - 1}
            className="stroke-foreground"
            strokeWidth={1.5}
          />
          {chosen.temperatureC !== null && (
            <circle
              cx={x(chosen.at)}
              cy={temperatureY(chosen.temperatureC)}
              r={4.5}
              className="fill-danger stroke-foreground"
              strokeWidth={2}
            />
          )}
        </g>
      )}
    </svg>
  );
}

interface ChartTextProps {
  x: number;
  y: number;
  /** 線に重なる値。太くし、面の色で縁取って線から浮かせる。 */
  strong?: boolean;
  className?: string;
  children: ReactNode;
}

function ChartText({ x, y, strong = false, className, children }: ChartTextProps) {
  return (
    <text
      x={x}
      y={y}
      textAnchor="middle"
      fontSize={TEXT_PX}
      className={cn("fill-foreground", strong && "stroke-window font-semibold", className)}
      strokeWidth={strong ? 3 : 0}
      paintOrder="stroke"
    >
      {children}
    </text>
  );
}

function RowIcon({ Icon, top }: { Icon: MapIconComponent; top: number }) {
  return (
    <g aria-hidden="true" transform={`translate(0 ${top})`}>
      <Icon size={ROW_ICON} />
    </g>
  );
}

/** 風の3時間。段の字を矢印より先に残し、どちらも入らない幅なら色だけにする。 */
const WIND_ARROW_SPACE = 20;
function WindBand({
  left,
  width,
  slot,
  mapBearingDeg,
}: {
  left: number;
  width: number;
  slot: ForecastSlot;
  mapBearingDeg: number;
}) {
  const { band, opacity, arrow } = WIND_COLORS[slot.wind_hardness];
  const range = windRange(slot);
  const showsRange = textWidth(range) <= width + 2;
  const showsArrow = slot.wind_direction_deg !== null && textWidth(range) + WIND_ARROW_SPACE <= width;
  const middle = WIND_TOP + WIND_HEIGHT / 2;
  return (
    <g data-wind={slot.wind_hardness}>
      <rect x={left} y={WIND_TOP} width={width} height={WIND_HEIGHT} rx={4} className={band} opacity={opacity} />
      {showsArrow && (
        <path
          data-wind-arrow=""
          d="M0 5V-5M-3.5 -1.5L0 -5L3.5 -1.5"
          transform={`translate(${left + 10} ${middle}) rotate(${downwindOnMapDeg(slot.wind_direction_deg!, mapBearingDeg)})`}
          fill="none"
          className={arrow}
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {showsRange && (
        <ChartText x={left + width / 2 + (showsArrow ? 7 : 0)} y={middle + 4}>
          {range}
        </ChartText>
      )}
    </g>
  );
}

/** 注意報級の時間帯の1行。名前は一番長い帯の中に書き、収まらなければ空いている所（帯の並びの右・左・帯の間の順）に書く。 */
const ADVISORY_GAP = 4;
function AdvisoryRow({ top, label, spans }: { top: number; label: string; spans: { left: number; right: number }[] }) {
  const width = textWidth(label);
  const first = spans[0];
  const last = spans[spans.length - 1];
  const widest = spans.reduce((best, span) => (span.right - span.left > best.right - best.left ? span : best));
  const inside = width + 6 <= widest.right - widest.left;
  const between = spans
    .slice(1)
    .map((span, index) => ({ left: spans[index].right, right: span.left }))
    .find(({ left, right }) => width + ADVISORY_GAP * 2 <= right - left);
  const right = last.right + ADVISORY_GAP + width / 2;
  const left = first.left - ADVISORY_GAP - width / 2;
  const center = inside
    ? (widest.left + widest.right) / 2
    : right + width / 2 <= WIDTH
      ? right
      : left - width / 2 >= AXIS_LEFT || between === undefined
        ? Math.max(left, AXIS_LEFT + width / 2)
        : (between.left + between.right) / 2;
  return (
    <g>
      {spans.map(({ left, right }) => (
        <rect key={left} x={left} y={top} width={right - left} height={ADVISORY_HEIGHT} rx={3} fill={ADVISORY_COLOR} />
      ))}
      <ChartText x={center} y={top + 12} className={cn("font-bold", inside && "fill-black")}>
        {label}
      </ChartText>
    </g>
  );
}
