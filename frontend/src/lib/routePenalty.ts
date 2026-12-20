// ルートの応答の代償の内訳（`penalty`。軸ごとの秒と、避け方の倍率が好む道で下げた秒・避ける道で上乗せした秒と、曲がる所の罰の秒と、
// その和）を、画面が読む形にする。候補・区間・編集の差が同じ形を読む。

import { translate } from "@/i18n/config";
import { formatDurationShort, formatMinutes, reachesMinute } from "@/lib/duration";
import { signMark } from "@/lib/numberFormat";
import palette from "@/types/generated/palette.json";
import type { RouteCandidate } from "@/types/route";

/** 内訳の行の名前と色を引く、費用の軸の一覧（`hooks/useCostAxisCatalog.ts: CostAxisCatalog`が満たす）。 */
export interface PenaltyCatalog {
  axes: readonly { readonly axisId: string; readonly label: string; readonly iconId: string }[];
  axisColors: Readonly<Record<string, string>>;
  /** 一覧が届いたか（届くまでは軸の名前が分からない）。 */
  loaded: boolean;
  /** 一覧の取得に失敗し、まだ一度も届いていないか。 */
  failed: boolean;
}

/** 内訳の1行。 */
export interface PenaltyRow {
  /** 軸id。 */
  id: string;
  label: string;
  /** 軸の絵の名前（一覧に無い軸は null）。 */
  iconId: string | null;
  seconds: number;
  color: string;
}

/** 一覧が届いていない間に、行の名前の代わりに出す語（取れない間は「取得できません」、届くまでは「読み込み中」）。 */
function pendingCatalogLabel(catalog: { readonly failed: boolean }): string {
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

/** 内訳の行: 軸を一覧の順に（一覧が届くまでは応答の順）。秒が0の軸も残す（効くはずの軸が効かなかったことも判断の材料に
 * なる）。避け方の倍率が増減した秒は行に出さない（地図のルートの線の両脇の線が、好む・避けるの区間を見せる）。 */
export function penaltyRows(axisSeconds: Readonly<Record<string, number>>, catalog: PenaltyCatalog): PenaltyRow[] {
  const listed = catalog.axes.map((axis) => axis.axisId);
  return Object.keys(axisSeconds)
    .sort((a, b) => listed.indexOf(a) - listed.indexOf(b))
    .map((id) => ({
      id,
      label: costAxisLabel(catalog, id),
      iconId: catalog.axes.find((axis) => axis.axisId === id)?.iconId ?? null,
      seconds: axisSeconds[id],
      color: costAxisColor(catalog, id),
    }));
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

/** おすすめの理由の項。 */
export type ReasonTerm = "duration" | "burden" | "avoidance" | "rideBand" | "uturn";

type ReasonRoute = Pick<
  RouteCandidate,
  "kind" | "estimated_duration_seconds" | "cost_seconds" | "distance_km" | "penalty"
>;

/** 生成した候補の、おすすめの順を決めた費用（`cost_seconds`）の内訳: 所要時間と負荷に、好む・避ける道・走りたい所・Uターンの分を
 * 足したもの（費用は所要時間と内訳の和、`total_seconds`）。足す分は分へ丸めて0の項を落とす。周回は1kmあたりで比べて並ぶので、その
 * 値も返す。組み合わせたルートはおすすめの順に並ばず、所要時間の無い候補は費用に時間が入らないので null。 */
export function recommendationReason(route: ReasonRoute): {
  terms: { term: ReasonTerm; seconds: number }[];
  totalSeconds: number;
  perKmSeconds: number | null;
} | null {
  const duration = route.estimated_duration_seconds;
  if (route.kind === "spliced" || duration === null) return null;
  const { penalty } = route;
  const adjustments = [
    { term: "avoidance" as const, seconds: penalty.preferred_seconds + penalty.avoided_seconds },
    { term: "rideBand" as const, seconds: penalty.ride_band_seconds },
    { term: "uturn" as const, seconds: penalty.turn_penalty_seconds },
  ].filter(({ seconds }) => reachesMinute(seconds));
  return {
    terms: [
      { term: "duration", seconds: duration },
      { term: "burden", seconds: penalty.burden_seconds },
      ...adjustments,
    ],
    totalSeconds: route.cost_seconds,
    perKmSeconds: route.kind === "loop" && route.distance_km > 0 ? route.cost_seconds / route.distance_km : null,
  };
}
