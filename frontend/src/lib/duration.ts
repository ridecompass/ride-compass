// 時間の長さの単位と、画面での書き方。所要時間・待ち時間・保持時間を、どの画面でも同じ「N分」の形で書く。

import { translate } from "@/i18n/config";

export const SECOND_MS = 1000;
export const MINUTE_MS = 60 * SECOND_MS;
export const HOUR_MS = 60 * MINUTE_MS;

/** 分の単位の書き方。 */
export const MINUTE_UNIT = translate("common.minuteUnit");

/** 秒を分へ（丸めない）。 */
export function secondsToMinutes(seconds: number): number {
  return (seconds * SECOND_MS) / MINUTE_MS;
}

/** 秒を、分へ丸めた数にする。 */
function roundedMinutes(seconds: number): number {
  return Math.round(secondsToMinutes(seconds));
}

/** 秒の大きさ（符号を除く）が、分へ丸めて1分以上か。0は1分以上でない。 */
export function reachesMinute(seconds: number): boolean {
  return roundedMinutes(Math.abs(seconds)) >= 1;
}

/** 秒を、分へ丸めて「38分」の形にする。 */
export function formatMinutes(seconds: number): string {
  return `${roundedMinutes(seconds)}${MINUTE_UNIT}`;
}

/** 秒を「102分」「38分」の形にする（1時間を超えても分で書く）。1分未満は「1分未満」。 */
export function formatDurationShort(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  if (!reachesMinute(seconds)) return translate("common.underOneMinute");
  return formatMinutes(seconds);
}
export const DAY_MS = 24 * HOUR_MS;
