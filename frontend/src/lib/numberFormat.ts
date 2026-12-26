// 数の丸めと、差の符号の書き方と、道のりの km を画面に出す桁。

/** 値を小数`digits`桁へ丸める。 */
export function roundToDigits(value: number, digits: number): number {
  return Number(value.toFixed(digits));
}

/** 差の前に置く符号。正は「+」、負は「−」（U+2212。ハイフンより数字の幅に揃う）、0は付けない。 */
export function signMark(value: number): string {
  if (value > 0) return "+";
  if (value < 0) return "−";
  return "";
}

/** 道のりの km を画面に出す桁と単位。 */
export const DISTANCE_SHOWN = { digits: 1, unit: "km" } as const;

/** 値の表記（例: `12.3km`・`38分`）。 */
export function formatMetric(shown: { digits: number; unit: string }, value: number): string {
  return `${value.toFixed(shown.digits)}${shown.unit}`;
}

/** 道のり`km`の数の部分（単位は文の側が付ける）。 */
export function formatKm(km: number): string {
  return km.toFixed(DISTANCE_SHOWN.digits);
}
