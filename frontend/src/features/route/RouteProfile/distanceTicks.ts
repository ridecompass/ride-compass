import type { ProfileView } from "@/features/route/ProfileChart/profileScale";
import { DISTANCE_SHOWN, formatKm, formatMetric } from "@/lib/numberFormat";

/** 距離の目盛りの刻みの候補（km）。札が重ならず、目盛りが`MAX_TICKS`以下になる最小の刻みを使う。 */
const TICK_STEPS_KM = [1, 2, 5, 10, 20, 50, 100, 200];
const MAX_TICKS = 5;
/** 札の1字の幅の見積もり（字の大きさに対する比）。数字を等幅で出す字体の数字と「km」の字の幅を上から抑える。 */
const CHAR_WIDTH_EM = 0.65;
/** 札どうしの間に空ける幅（字の大きさに対する比）。 */
const LABEL_GAP_EM = 0.5;

/** 刻みの目盛り1つ。`ratio`は見せている範囲の左端からの割合（0〜1）で、札はその位置の真ん中に置く。 */
type DistanceTick = { readonly km: number; readonly label: string; readonly ratio: number };

/** 距離の目盛りの札。`start`は左端に左寄せで、`end`は右端に右寄せで置く。 */
export type DistanceAxis = { readonly start: string; readonly ticks: readonly DistanceTick[]; readonly end: string };

/** 見せている範囲`view`を幅`widthPx`の段に並べる距離の目盛り。札の幅を字の大きさ`fontPx`と字数から見積もり、刻みの札どうしと、
 * 刻みの札と両端の札が重ならないよう、刻みを選んで両端に近い札を落とす。幅が分からない（0）間は刻みを出さない。 */
export function distanceTicks(view: ProfileView, widthPx: number, fontPx: number): DistanceAxis {
  const start = view.startKm === 0 ? "0" : formatKm(view.startKm);
  const end = formatMetric(DISTANCE_SHOWN, view.endKm);
  const spanKm = view.endKm - view.startKm;
  if (spanKm <= 0 || widthPx <= 0) return { start, ticks: [], end };

  const textPx = (text: string) => text.length * fontPx * CHAR_WIDTH_EM;
  const gapPx = fontPx * LABEL_GAP_EM;
  const leftmost = textPx(start) + gapPx;
  const rightmost = widthPx - textPx(end) - gapPx;
  for (const stepKm of TICK_STEPS_KM) {
    const first = Math.floor(view.startKm / stepKm) + 1;
    const last = Math.ceil(view.endKm / stepKm) - 1;
    if (last - first + 1 > MAX_TICKS) continue;
    const candidates = Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => {
      const km = (first + index) * stepKm;
      return { km, label: String(km), ratio: (km - view.startKm) / spanKm };
    });
    const widest = Math.max(0, ...candidates.map((tick) => textPx(tick.label)));
    if ((stepKm / spanKm) * widthPx < widest + gapPx) continue;
    const ticks = candidates.filter((tick) => {
      const center = tick.ratio * widthPx;
      const half = textPx(tick.label) / 2;
      return center - half >= leftmost && center + half <= rightmost;
    });
    return { start, ticks, end };
  }
  return { start, ticks: [], end };
}
