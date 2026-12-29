import { useTranslations } from "next-intl";

import { HardSpotMark } from "@/components/HardSpotMark/HardSpotMark";
import { Button } from "@/components/ui/Button/Button";
import { useHardSpotAmount } from "@/features/route/useHardSpotAmount";
import { cn } from "@/lib/cn";
import type { HardSpot } from "@/types/route";

import { PROFILE_VIEW_HEIGHT } from "./profileScale";

/** 難所の印の径（px）と、印が重ならないように空ける幅（図の幅に対する割合）。 */
const MARK_PX = 20;
const MARK_GAP = 0.08;

/** 左から並んだ位置`at`（0〜1）を、間が`MARK_GAP`より狭ければ右へずらし、右の端を越えた分は左へ詰める。入りきらない数なら等間隔に並べる。 */
function spread(at: readonly number[]): number[] {
  const gap = Math.min(MARK_GAP, 1 / at.length);
  const placed = at.map((v) => Math.max(gap / 2, v));
  for (let i = 1; i < placed.length; i++) placed[i] = Math.max(placed[i], placed[i - 1] + gap);
  let right = 1 - gap / 2;
  for (let i = placed.length - 1; i >= 0; i--) {
    placed[i] = Math.min(placed[i], right);
    right = placed[i] - gap;
  }
  return placed;
}

export interface SpotChoice {
  /** 通る順の難所。 */
  readonly spots: readonly HardSpot[];
  /** 選んでいる難所の番号。 */
  readonly focus: readonly number[];
  readonly onFocus: (index: number) => void;
}

interface SpotMarksProps extends SpotChoice {
  /** ルートの上の距離を、図の横の位置（見せている範囲の左の端が0、右の端が1）にする。 */
  ratioOf: (km: number) => number;
  /** 図の横の位置での、標高の線の縦座標（0〜`PROFILE_VIEW_HEIGHT`）。 */
  yAt: (ratio: number) => number;
}

/** 標高の線の上に置く、難所の印。押すと名前を出す。`position: relative`の、図だけを入れた枠の中に置く。 */
export function SpotMarks({ spots, focus, onFocus, ratioOf, yAt }: SpotMarksProps) {
  const t = useTranslations("route.spot");
  const amountOf = useHardSpotAmount();
  const inView = spots
    .map((spot, index) => ({ spot, index, ratio: ratioOf((spot.start_km + spot.end_km) / 2) }))
    .filter(({ ratio }) => ratio >= 0 && ratio <= 1);
  const marks = spread(inView.map(({ ratio }) => ratio)).map((ratio, i) => {
    const { spot, index } = inView[i];
    return { spot, amount: amountOf(spot), index, ratio, y: yAt(ratio) };
  });
  const focused = marks.find(({ index }) => focus.includes(index));
  return (
    <>
      {marks.map(({ spot, amount, index, ratio, y }) => (
        <Button
          key={index}
          variant="ghost"
          size="bare"
          className="absolute size-6 -translate-1/2 justify-center rounded-full border-0"
          style={{ left: `${ratio * 100}%`, top: `${(y / PROFILE_VIEW_HEIGHT) * 100}%` }}
          aria-label={`${spot.name} ${amount}`.trimEnd()}
          aria-pressed={focus.includes(index)}
          onClick={() => onFocus(index)}
          usage={t("usage")}
        >
          <HardSpotMark spot={spot} size={MARK_PX} pressed={focus.includes(index)} />
        </Button>
      ))}
      {focused && (
        // 印に重ならないよう、印が図の下寄りなら上の端に、上寄りなら下の端に出す。横は、図からはみ出さないように寄せる。
        <p
          aria-hidden="true"
          className={cn(
            "text-caption pointer-events-none absolute m-0 rounded-sm bg-surface px-1.5 py-1 leading-none whitespace-nowrap tabular-nums shadow-float",
            focused.y > PROFILE_VIEW_HEIGHT / 2 ? "top-0" : "bottom-0",
          )}
          style={{ left: `${focused.ratio * 100}%`, transform: `translateX(-${focused.ratio * 100}%)` }}
        >
          <span className="font-bold">{focused.spot.name}</span> {focused.amount}
        </p>
      )}
    </>
  );
}
