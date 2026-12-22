// 道のりのグラフの負荷の表し: 札の行の並びと「ほか」への振り分け、標高の図に塗る坂、登坂以外の帯の濃淡の段。

import { reachesMinute } from "@/lib/duration";
import type { RouteStretch } from "@/lib/routeDistance";
import type { RouteSegmentDetail } from "@/types/route";

import type { LinePoint } from "./profileLayers";

/** 坂に数える区間の、登坂の秒の下限。 */
export const SLOPE_SEGMENT_MIN_SECONDS = 20;
/** 坂の途中で、下限に届かない区間をいくつまで挟んでつなぐか。 */
const SLOPE_GAP_SEGMENTS = 1;
/** 塗る坂の、つないだ区間の登坂の秒の合計の下限。 */
export const SLOPE_MIN_SECONDS = 60;

/** 札の行に出す負荷1つ。 */
export type BurdenChip = { readonly axisId: string; readonly seconds: number };

/** 候補全体の軸ごとの秒を、札の並び（大きい順）と、最初に出す軸に分ける。最初に出すのは分へ丸めて1分以上の軸。 */
export function burdenChips(axisSeconds: Readonly<Record<string, number>>): {
  chips: BurdenChip[];
  initiallyShown: string[];
} {
  const chips = Object.entries(axisSeconds)
    .map(([axisId, seconds]) => ({ axisId, seconds }))
    .sort((a, b) => b.seconds - a.seconds);
  return { chips, initiallyShown: chips.filter(({ seconds }) => reachesMinute(seconds)).map(({ axisId }) => axisId) };
}

/** 札を1行に入る分と「ほか」に分ける。`chips`は大きい順で、`widths`は札ごとの幅、`rowWidth`は行の幅、`otherWidth`は「ほか」の札の幅、
 * `gap`は札の間。1分未満の札はいつも「ほか」に入れ、1行に入らなくなった札から後ろも「ほか」に入れる（折り返さない）。「ほか」に
 * 何も入らなければ「ほか」の札の幅を取らない。行をまだ測っていない（`rowWidth`が0以下）間は、1分以上の札をすべて行に置く。 */
export function splitChipRow(
  chips: readonly BurdenChip[],
  widths: readonly number[],
  rowWidth: number,
  otherWidth: number,
  gap: number,
): { row: BurdenChip[]; other: BurdenChip[] } {
  const major = chips.filter(({ seconds }) => reachesMinute(seconds));
  const minor = chips.filter(({ seconds }) => !reachesMinute(seconds));
  if (rowWidth <= 0) return { row: major, other: minor };
  const widthOf = (chip: BurdenChip) => widths[chips.indexOf(chip)] ?? 0;
  const fitting = (limit: number) => {
    let used = 0;
    let count = 0;
    for (const chip of major) {
      const next = used + (count > 0 ? gap : 0) + widthOf(chip);
      if (next > limit) break;
      used = next;
      count += 1;
    }
    return count;
  };
  const all = fitting(rowWidth);
  const count = all === major.length && minor.length === 0 ? all : fitting(rowWidth - otherWidth - gap);
  return { row: major.slice(0, count), other: [...major.slice(count), ...minor] };
}

/** 標高の図に塗る坂1つ。 */
type ClimbSlope = {
  readonly startKm: number;
  readonly endKm: number;
  /** つないだ区間の登坂の秒の合計。 */
  readonly seconds: number;
  /** 坂の中で上る高さ（標高の線の上りの和。m）。坂の中に標高が無ければnull。 */
  readonly gainM: number | null;
};

/** 登坂の軸`axisId`の秒が下限以上の区間を、下限に届かない区間を`SLOPE_GAP_SEGMENTS`まで挟んでつなぎ、合計が`SLOPE_MIN_SECONDS`以上の
 * ものを坂にする。上る高さは標高の線`runs`（`profileLayers.ts: layerLine`）の、坂の範囲の点の上りの和。 */
export function climbSlopes(
  columns: readonly RouteStretch<Pick<RouteSegmentDetail, "penalty">>[],
  axisId: string,
  runs: readonly (readonly LinePoint[])[],
): ClimbSlope[] {
  const secondsOf = (index: number) => columns[index].segment.penalty.axis_seconds[axisId] ?? 0;
  const groups: { first: number; last: number }[] = [];
  columns.forEach((_, index) => {
    if (secondsOf(index) < SLOPE_SEGMENT_MIN_SECONDS) return;
    const open = groups.at(-1);
    if (open !== undefined && index - open.last - 1 <= SLOPE_GAP_SEGMENTS) open.last = index;
    else groups.push({ first: index, last: index });
  });
  return groups.flatMap(({ first, last }) => {
    let seconds = 0;
    for (let index = first; index <= last; index += 1) seconds += secondsOf(index);
    if (seconds < SLOPE_MIN_SECONDS) return [];
    const startKm = columns[first].startKm;
    const endKm = columns[last].endKm;
    return [{ startKm, endKm, seconds, gainM: gainBetween(runs, startKm, endKm) }];
  });
}

function gainBetween(runs: readonly (readonly LinePoint[])[], startKm: number, endKm: number): number | null {
  let gain = 0;
  let found = false;
  for (const run of runs) {
    const inside = run.filter((point) => point.km >= startKm && point.km <= endKm);
    if (inside.length > 0) found = true;
    for (let index = 1; index < inside.length; index += 1)
      gain += Math.max(0, inside[index].value - inside[index - 1].value);
  }
  return found ? gain : null;
}

/** 1kmあたりの秒`value`が入るレンズの段の番号（いちばん下の段が0）。境目ちょうどは上の段に入れ、地図の線と同じ段にする。値が無ければ0。 */
export function lensLevel(thresholds: readonly number[], value: number | null | undefined): number {
  if (value == null) return 0;
  return thresholds.filter((threshold) => value >= threshold).length;
}

/** いちばん薄い段の不透明度（地の色と見分けられる濃さ）。 */
const LIGHTEST_SHADE = 0.3;

/** 段の番号の濃さ（不透明度）。いちばん下の段は塗らない（null）。上の段ほど濃く、いちばん上が1。 */
export function levelShade(level: number, levelCount: number): number | null {
  if (level <= 0) return null;
  const top = levelCount - 1;
  return top <= 1 ? 1 : LIGHTEST_SHADE + ((1 - LIGHTEST_SHADE) * (level - 1)) / (top - 1);
}
