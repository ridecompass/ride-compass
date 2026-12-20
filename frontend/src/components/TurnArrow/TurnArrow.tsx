import { translate } from "@/i18n/config";
import type { PlanePoint } from "@/lib/localPlane";
import type { RouteTurn } from "@/types/route";

import { ROUTE_STROKE, turnArrowLayout, VIEW } from "./turnArrowLayout";
import type { TurnShape } from "./turnShape";

// 走行中の曲がる所の絵。**曲がる所のカードと地図の曲がる所の札は同じ絵**を出し、どちらを見ても同じ形に読めるようにする。

/** 曲がる向きの読み上げの言葉。 */
export function turnLabel(direction: RouteTurn["direction"]): string {
  return translate(`common.turn.${direction}`);
}

function pathOf(points: readonly PlanePoint[], close = false): string {
  const d = points.map(({ x, y }, i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  return close ? `${d} Z` : d;
}

/** 曲がる所の絵: 交差点へ入る向きを上にした前後のルートの線と矢じりに、交差点に集まるほかの道を薄く描き足す。 */
export function TurnArrow({ shape, size }: { shape: TurnShape; size: number }) {
  const { line, head, crossing, otherRoads } = turnArrowLayout(shape);
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${VIEW} ${VIEW}`}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <g opacity={0.38} strokeWidth={4}>
        {otherRoads.map((road, i) => (
          <path key={i} d={pathOf(road)} />
        ))}
        <circle cx={crossing.x} cy={crossing.y} r={3.2} fill="currentColor" stroke="none" />
      </g>
      <path d={pathOf(line)} strokeWidth={ROUTE_STROKE} />
      {head.length > 0 && <path d={pathOf(head, true)} fill="currentColor" stroke="none" />}
    </svg>
  );
}
