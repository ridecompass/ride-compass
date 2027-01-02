// ルートの応答の代償の内訳（`penalty`。軸ごとの秒と、避け方の倍率が好む道で下げた秒・避ける道で上乗せした秒と、曲がる所の罰の秒と、
// その和）を、画面が読む形にする。候補と編集の差が同じ形を読む。

import { translate } from "@/i18n/config";
import { reachesMinute, secondsToMinutes } from "@/lib/duration";
import { DISTANCE_SHOWN, signMark } from "@/lib/numberFormat";
import palette from "@/types/generated/palette.json";

/** 一覧が届いていない間に、名前や値の代わりに出す語（取れない間は「取得できません」、届くまでは「読み込み中」）。 */
export function pendingCatalogLabel(catalog: { readonly failed: boolean }): string {
  return translate(catalog.failed ? "common.costAxisCatalog.failed" : "common.costAxisCatalog.loading");
}

/** 費用の軸`axisId`の名前。一覧が届いていなければ`pendingCatalogLabel`。届いた一覧に無い軸は、同じbackendの応答どうしの
 * 食い違いなので投げる（画面のエラーの境目が出す）。 */
export function costAxisLabel(
  catalog: {
    readonly axes: readonly { readonly axisId: string; readonly label: string }[];
    readonly loaded: boolean;
    readonly failed: boolean;
  },
  axisId: string,
): string {
  if (!catalog.loaded) return pendingCatalogLabel(catalog);
  const axis = catalog.axes.find((listed) => listed.axisId === axisId);
  if (axis === undefined) throw new Error(`要因 ${axisId} が一覧にありません`);
  return axis.label;
}

/** 費用の軸`axisId`の識別色。一覧が届いていなければ`palette.semantic.neutral`。届いた一覧に無い軸は、名前（`costAxisLabel`）と
 * 同じく投げる——既定の色で塗ると、どの軸か分からない面や棒が黙って出る。 */
export function costAxisColor(
  catalog: { readonly axisColors: Readonly<Record<string, string>>; readonly loaded: boolean },
  axisId: string,
): string {
  if (!catalog.loaded) return palette.semantic.neutral;
  const color = catalog.axisColors[axisId];
  if (color === undefined) throw new Error(`要因 ${axisId} の色が一覧にありません`);
  return color;
}

/** 負荷の秒を「12」「−3」の形にする（分に直した数。到着が遅れる時間ではないので、所要時間と読み違える「分」を付けない）。好む道で下げて
 * 負になったものは「−」。0は「0」、1に満たないものは「1未満」（効かなかった負荷と、わずかに効いた負荷を分ける）。 */
export function formatBurden(seconds: number): string {
  if (seconds !== 0 && !reachesMinute(seconds)) return translate("common.underOneBurden");
  return `${seconds < 0 ? signMark(seconds) : ""}${Math.round(secondsToMinutes(Math.abs(seconds)))}`;
}

/** 1kmあたりの負荷の秒を「2.0/km」の形にする（`formatBurden`と同じ数え方）。 */
export function formatBurdenPerKm(secondsPerKm: number): string {
  return `${secondsToMinutes(secondsPerKm).toFixed(1)}/${DISTANCE_SHOWN.unit}`;
}
