// 出発時刻ピッカー（RideConditionBar）のドラッグタイムライン用の目盛り生成。気象レイヤーの
// 取得結果に依存しない理由と刻みの粒度はdocs/modules/frontend/dynamic-weather-layers.md
// 「共有タイムラインのラベル」節が持つ。
import { translate } from "@/i18n/config";
import { HOUR_MS, MINUTE_MS, MINUTE_UNIT } from "@/lib/duration";
import { formatJstDateTime, formatJstHourMinute, jstParts } from "@/lib/time";
import type { RulerFrame } from "@/components/ui/Ruler/Ruler";
import { DEPARTURE_STEP_MS, floorToDepartureStep } from "@/features/conditions/rideConditions";
import { mapDisplay } from "@/types/generated/mapDisplay";

/** 目盛りの刻み。5分刻みは直近だけを、1時間刻みはMSMの予報を読む先までを並べる。 */
export type DepartureStep = "5min" | "hour";

/** 刻みの幅（ms）。札はこの幅から書く。 */
const STEP_MS: Record<DepartureStep, number> = { "5min": DEPARTURE_STEP_MS, hour: HOUR_MS };

export const DEPARTURE_STEPS: readonly { value: DepartureStep; label: string }[] = (
  Object.keys(STEP_MS) as DepartureStep[]
).map((value) => {
  const ms = STEP_MS[value];
  return {
    value,
    label:
      ms % HOUR_MS === 0
        ? translate("conditions.departure.hours", { hours: String(ms / HOUR_MS) })
        : `${ms / MINUTE_MS}${MINUTE_UNIT}`,
  };
});

export function isDepartureStep(value: string): value is DepartureStep {
  return DEPARTURE_STEPS.some((step) => step.value === value);
}

const FINE_WINDOW_MS = HOUR_MS;
// 出発時刻を選べる先は、MSMの予報を読む先まで。
const HORIZON_MS = mapDisplay.weather.msmForecastHours * HOUR_MS;

/** anchor（ポップオーバーを開いた時点の時刻）を5分刻みへ切り下げた「今」を先頭にした目盛りを生成する。
 * 5分刻みは「今」から60分先までを5分ずつ、1時間刻みは「今」の後の正時だけをMSMの予報を読む先まで並べる。 */
export function buildDepartureTimeline(anchor: Date, step: DepartureStep): Date[] {
  const nowMs = floorToDepartureStep(anchor.getTime());
  const times: Date[] = [new Date(nowMs)];
  if (step === "5min") {
    for (let t = nowMs + DEPARTURE_STEP_MS; t <= nowMs + FINE_WINDOW_MS; t += DEPARTURE_STEP_MS) {
      times.push(new Date(t));
    }
    return times;
  }
  const horizonMs = anchor.getTime() + HORIZON_MS;
  for (let t = Math.floor(nowMs / HOUR_MS) * HOUR_MS + HOUR_MS; t <= horizonMs; t += HOUR_MS) {
    times.push(new Date(t));
  }
  return times;
}

/** DynamicLayerTimeSlider向けのラベル列。長い線と時刻は、5分刻みは毎時0分と30分に、1時間刻みは日本時間の6時間ごとに置き、
 * その間の半ばに中の線を置く（数字の間を線6本分あけ、時刻の文字どうしを重ねない）。正時でない先頭の「今」は短い線にする。 */
export function buildDepartureFrames(timeline: readonly Date[], step: DepartureStep): RulerFrame[] {
  return timeline.map((time) => {
    const { hour, minute } = jstParts(time);
    const [position, period] = step === "5min" ? [minute, 30] : [hour, 6];
    const onGrid = step === "5min" || minute === 0;
    const tick = !onGrid
      ? undefined
      : position % period === 0
        ? "major"
        : position % (period / 2) === 0
          ? "mid"
          : undefined;
    return {
      label: formatJstDateTime(time),
      tick,
      tickLabel: tick === "major" ? formatJstHourMinute(time) : undefined,
    };
  });
}
