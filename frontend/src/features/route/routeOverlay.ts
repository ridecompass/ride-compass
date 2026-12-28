// 2本のルートを1枚のグラフに重ねるための横軸。同じ道を通る所は同じ位置に置き、道の違う所は長い方の幅を取る
// （短い方の右に残る空きが、そこで変わる距離になる）。
import { routeStretches } from "@/lib/routeDistance";
import type { RoadSpan, RouteCandidate, RouteSegmentDetail } from "@/types/route";

/** ルートの上の範囲。 */
export interface RouteRange {
  readonly route: RouteCandidate;
  readonly loKm: number;
  readonly hiKm: number;
}

/** 道のりが同じとみなす差（km）。2本のルートで別々に丸めた道のりの差を吸収する。 */
const NEAR_KM = 0.001;

/** 横軸の1区切り。`before`は今のルート、`after`は候補の範囲で、今のルートを逆にたどる所は`before`の大きい方が先に並ぶ。 */
interface OverlaySpan extends RoadSpan {
  readonly x: number;
  readonly width: number;
}

type Side = "before" | "after";

const lengthOf = ([from, to]: readonly [number, number]) => Math.abs(to - from);

/** 道の対応`spans`に、横軸の位置を付ける。 */
export function overlaySpans(spans: readonly RoadSpan[]): OverlaySpan[] {
  let x = 0;
  return spans.map((span) => {
    const width = Math.max(lengthOf(span.before), lengthOf(span.after));
    x += width;
    return { ...span, x: x - width, width };
  });
}

/** 横軸の長さ。 */
export const overlayWidth = (spans: readonly OverlaySpan[]) => {
  const last = spans.at(-1);
  return last === undefined ? 0 : last.x + last.width;
};

/** 候補の始まりから`km`の所の、横軸の位置。 */
export function overlayX(spans: readonly OverlaySpan[], km: number): number {
  const span = spans.find(({ after }) => km <= after[1]) ?? spans.at(-1);
  return span === undefined ? 0 : span.x + Math.max(0, Math.min(km, span.after[1]) - span.after[0]);
}

/** 標高の線の1点（横軸の位置と高さ）。 */
export type OverlayPoint = readonly [x: number, heightM: number];

/** 標高の線を、横軸の区切りごとに切って返す（空きをまたいで線を引かない）。 */
export function overlayLines(
  spans: readonly OverlaySpan[],
  side: Side,
  route: RouteCandidate,
): { same: boolean; points: OverlayPoint[] }[] {
  return spans.flatMap(({ same, x, [side]: [from, to] }) => {
    const points = route.geometry.coordinates.flatMap((p, i): OverlayPoint[] => {
      const km = route.point_distances_m[i] / 1000;
      const inside = km >= Math.min(from, to) - NEAR_KM && km <= Math.max(from, to) + NEAR_KM;
      return p.length > 2 && inside ? [[x + Math.abs(km - from), p[2]]] : [];
    });
    return points.length < 2 ? [] : [{ same, points: from > to ? points.reverse() : points }];
  });
}

/** ルートの区間を、横軸の区切りごとに切って返す。 */
function overlayPieces(
  spans: readonly OverlaySpan[],
  side: Side,
  route: RouteCandidate,
): { segment: RouteSegmentDetail; x: number; end: number }[] {
  const stretches = routeStretches(route.segments);
  return spans.flatMap(({ x, [side]: [from, to] }) => {
    const pieces = stretches.flatMap(({ segment, startKm, endKm }) => {
      const a = Math.max(startKm, Math.min(from, to));
      const b = Math.min(endKm, Math.max(from, to));
      const [at, end] = [x + Math.abs(a - from), x + Math.abs(b - from)];
      return b <= a ? [] : [{ segment, x: Math.min(at, end), end: Math.max(at, end) }];
    });
    return from > to ? pieces.reverse() : pieces;
  });
}

/** 負荷の帯の1つ。`differs`は、もう1本のルートと負荷の色が違う（か、もう1本に道が無い）所か。 */
interface LoadBlock {
  readonly side: Side;
  readonly differs: boolean;
  readonly x: number;
  readonly width: number;
  readonly color: string | undefined;
}

/** 負荷の帯の1つの最も短い幅（横軸の長さに対する割合）。これより細かい区間は、まとめて平均の負荷にする。 */
const LOAD_MIN_RATIO = 1 / 24;

/** 2本のルートの負荷の帯を、同じ横の位置で返す。 */
export function overlayLoads(
  spans: readonly OverlaySpan[],
  before: RouteCandidate | null,
  after: RouteCandidate,
  colorOf: (segment: RouteSegmentDetail, secondsPerKm: number) => string | undefined,
): LoadBlock[] {
  const total = overlayWidth(spans);
  const least = total * LOAD_MIN_RATIO;
  const pieces = {
    before: before === null ? [] : overlayPieces(spans, "before", before),
    after: overlayPieces(spans, "after", after),
  };
  // 逆に回る候補は同じ道でも登りと下りで負荷が変わり、違う所も細かく散るので、道の違いでは区切らない。
  const turned = spans.some(({ before: [from, to] }) => from > to);
  const groups = turned ? [{ same: false, x: 0, width: total }] : spans;
  const cells = groups.flatMap(({ same, x, width }) => {
    const end = x + width;
    const cuts = [x];
    for (const cut of [...pieces.before, ...pieces.after]
      .flatMap((piece) => [piece.x, piece.end])
      .sort((a, b) => a - b))
      if (cut - cuts[cuts.length - 1] >= least && end - cut >= least) cuts.push(cut);
    return cuts.map((from, i) => ({ same, from, to: cuts[i + 1] ?? end }));
  });
  const blockOf = (side: Side, from: number, to: number): LoadBlock | null => {
    const inside = pieces[side].filter((piece) => piece.end > from && piece.x < to);
    if (inside.length === 0) return null;
    let [seconds, km] = [0, 0];
    for (const { segment, x, end } of inside) {
      const length = Math.min(end, to) - Math.max(x, from);
      km += length;
      if (segment.distance_km > 0) seconds += (segment.penalty.burden_seconds / segment.distance_km) * length;
    }
    const last = Math.min(to, Math.max(...inside.map(({ end }) => end)));
    return {
      side,
      differs: true,
      x: from,
      width: (to - last < least / 2 ? to : last) - from,
      color: colorOf(inside[0].segment, seconds / km),
    };
  };
  const blocks = cells.flatMap(({ same, from, to }): LoadBlock[] => {
    const [a, b] = [blockOf("before", from, to), blockOf("after", from, to)];
    if (a !== null && b !== null && (same || (a.color === b.color && a.width === b.width)))
      // 同じ道の負荷は同じだが、区間の切れ目がルートごとに違って平均がずれるので、候補の色にそろえる。
      return [a, b].map((block) => ({ ...block, color: b.color, differs: false }));
    return [a, b].filter((block) => block !== null);
  });
  // 隣どうしで同じ見た目の帯は1つにつなぐ。
  const joined: LoadBlock[] = [];
  for (const block of blocks) {
    const i = joined.findLastIndex(({ side }) => side === block.side);
    const last = joined[i];
    if (
      last !== undefined &&
      last.color === block.color &&
      last.differs === block.differs &&
      Math.abs(last.x + last.width - block.x) < 1e-6
    )
      joined[i] = { ...last, width: last.width + block.width };
    else joined.push(block);
  }
  return joined;
}
