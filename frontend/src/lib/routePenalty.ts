// ルートの応答の代償の内訳（`penalty`。軸ごとの秒と、避け方の倍率が好む道で下げた秒・避ける道で上乗せした秒と、曲がる所の罰の秒と、
// その和）を、画面が読む形にする。候補と編集の差が同じ形を読む。

import { translate } from "@/i18n/config";
import { formatDurationShort, formatMinutes } from "@/lib/duration";
import { signMark } from "@/lib/numberFormat";
import palette from "@/types/generated/palette.json";

/** 軸の名前と色を引く、費用の軸の一覧（`hooks/useCostAxisCatalog.ts: CostAxisCatalog`が満たす）。 */
export interface PenaltyCatalog {
  axes: readonly { readonly axisId: string; readonly label: string }[];
  axisColors: Readonly<Record<string, string>>;
  /** 一覧が届いたか（届くまでは軸の名前が分からない）。 */
  loaded: boolean;
  /** 一覧の取得に失敗し、まだ一度も届いていないか。 */
  failed: boolean;
}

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

/** 負荷の秒の前に置く符号。好む道で下がった負は「−」、ほかは「+」（0も「+0分」として効かなかったことを見せる）。 */
function penaltySign(seconds: number): string {
  return signMark(seconds) || "+";
}

/** 負荷の秒を「+12分」「−3分」の形にする（所要時間に上乗せした分・好む道で下げた分として読む）。0は「+0分」（効かなかった軸を
 * 「1分未満」と見せない）。 */
export function formatPenalty(seconds: number): string {
  return `${penaltySign(seconds)}${seconds === 0 ? formatMinutes(0) : formatDurationShort(Math.abs(seconds))}`;
}
