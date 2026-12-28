// 2本のルートを1枚のグラフに重ねるための横軸。同じ道を通る所は同じ位置に置き、道の違う所は長い方の幅を取る
// （短い方の右に残る空きが、そこで変わる距離になる）。
import type { RouteRange } from "@/features/route/routeRange";
import { routeEdgeKms, routeStretches } from "@/lib/routeDistance";
import type { RouteCandidate, RouteSegmentDetail } from "@/types/route";

/** 道のりが同じとみなす差（km）。2本のルートで別々に丸めた道のりの差を吸収する。 */
const NEAR_KM = 0.001;

/** 1本のルートの、重ねる向きに沿った道の並び。`at`は道の境ごとの、始まりからの道のり（km）。 */
interface Track {
  readonly keys: readonly string[];
  readonly at: readonly number[];
}

/** 横軸の1区切り。値はどれもkmで、`now`・`next`はそれぞれのルートの始まりからの範囲。 */
interface OverlaySpan {
  readonly same: boolean;
  readonly x: number;
  readonly width: number;
  readonly now: readonly [number, number];
  readonly next: readonly [number, number];
}

/** 逆向きに走っても同じ道と数えるための、向きを除いた道の名前。 */
const roadOf = (edgeId: string) => edgeId.replace(/-(fwd|bwd)$/, "");

function trackOf({ route, loKm, hiKm }: RouteRange, turned: boolean, keyOf: (edgeId: string) => string): Track {
  const kms = routeEdgeKms(route);
  const inside = route.edge_ids.flatMap((id, i) =>
    kms[i] >= loKm - NEAR_KM && kms[i + 1] <= hiKm + NEAR_KM ? [{ id, i }] : [],
  );
  if (inside.length === 0) return { keys: [], at: [0] };
  const edges = [kms[inside[0].i], ...inside.map(({ i }) => kms[i + 1])];
  const keys = inside.map(({ id }) => keyOf(id));
  return turned
    ? { keys: keys.reverse(), at: edges.map((km) => edges[edges.length - 1] - km).reverse() }
    : { keys, at: edges.map((km) => km - edges[0]) };
}

/** 2つの並びに同じ順で現れる道の組（長さの和が一番大きいもの）。 */
function sharedRoads(a: Track, b: Track): [number, number][] {
  const width = b.keys.length + 1;
  const best = new Float64Array((a.keys.length + 1) * width);
  for (let i = a.keys.length - 1; i >= 0; i--)
    for (let j = b.keys.length - 1; j >= 0; j--) {
      const skip = Math.max(best[(i + 1) * width + j], best[i * width + j + 1]);
      best[i * width + j] =
        a.keys[i] === b.keys[j] ? Math.max(skip, best[(i + 1) * width + j + 1] + a.at[i + 1] - a.at[i]) : skip;
    }
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < a.keys.length && j < b.keys.length;) {
    const here = best[i * width + j];
    if (best[(i + 1) * width + j] === here) i++;
    else if (best[i * width + j + 1] === here) j++;
    else pairs.push([i++, j++]);
  }
  return pairs;
}

/** 今のルート`now`と候補`next`を重ねる横軸の区切り。`turned`は、候補が今のルートを逆に回るか（今のルートを逆からたどって重ねる）。 */
export function overlaySpans(now: RouteRange, next: RouteRange, turned: boolean): OverlaySpan[] {
  const keyOf = turned ? roadOf : (id: string) => id;
  const [a, b] = [trackOf(now, turned, keyOf), trackOf(next, false, keyOf)];
  const spans: OverlaySpan[] = [];
  let x = 0;
  const add = (same: boolean, i0: number, i1: number, j0: number, j1: number) => {
    const [from, to] = [
      [a.at[i0], a.at[i1]],
      [b.at[j0], b.at[j1]],
    ] as const;
    const width = Math.max(from[1] - from[0], to[1] - to[0]);
    if (width <= 0) return;
    const last = spans.at(-1);
    if (same && last?.same)
      spans[spans.length - 1] = {
        ...last,
        width: last.width + width,
        now: [last.now[0], from[1]],
        next: [last.next[0], to[1]],
      };
    else spans.push({ same, x, width, now: [from[0], from[1]], next: [to[0], to[1]] });
    x += width;
  };
  let [i, j] = [0, 0];
  for (const [p, q] of sharedRoads(a, b)) {
    add(false, i, p, j, q);
    add(true, p, p + 1, q, q + 1);
    [i, j] = [p + 1, q + 1];
  }
  add(false, i, a.keys.length, j, b.keys.length);
  return spans;
}

/** 横軸の長さ。 */
export const overlayWidth = (spans: readonly OverlaySpan[]) => {
  const last = spans.at(-1);
  return last === undefined ? 0 : last.x + last.width;
};

/** ルートの始まりから`km`の所の、横軸の位置。 */
export function overlayX(spans: readonly OverlaySpan[], side: "now" | "next", km: number): number {
  const span = spans.find((s) => km <= s[side][1] + 1e-9) ?? spans.at(-1);
  return span === undefined ? 0 : span.x + Math.max(0, Math.min(km, span[side][1]) - span[side][0]);
}

/** 標高の線の1点（横軸の位置と高さ）。 */
export type OverlayPoint = readonly [x: number, heightM: number];

/** 標高の線を、横軸の区切りごとに切って返す（空きをまたいで線を引かない）。 */
export function overlayLines(
  spans: readonly OverlaySpan[],
  side: "now" | "next",
  { route, loKm, hiKm }: RouteRange,
  turned: boolean,
): { same: boolean; points: OverlayPoint[] }[] {
  const points = route.geometry.coordinates.flatMap((p, i): [number, number][] => {
    const km = route.point_distances_m[i] / 1000;
    return p.length > 2 && km >= loKm - NEAR_KM && km <= hiKm + NEAR_KM ? [[turned ? hiKm - km : km - loKm, p[2]]] : [];
  });
  if (turned) points.reverse();
  return spans.flatMap((span) => {
    const [from, to] = span[side];
    const inside = points.filter(([km]) => km >= from - 1e-6 && km <= to + 1e-6);
    return inside.length < 2
      ? []
      : [{ same: span.same, points: inside.map(([km, height]): OverlayPoint => [span.x + km - from, height]) }];
  });
}

/** 違う所の前後に残す同じ道の長さ（違う所の長さに対する割合と、最も短い長さkm）。 */
const CONTEXT_RATIO = 0.25;
const CONTEXT_MIN_KM = 0.2;

/** 2本のルートの違う所と、その前後に少し残した同じ道だけの範囲（重なる道から分かれて、また重なるまでを図の幅いっぱいに見せる）。
 * `keep`の範囲（km）は必ず入れる。 */
export function closeUp(
  current: RouteCandidate,
  option: RouteCandidate,
  keep: readonly { readonly startKm: number; readonly endKm: number }[],
): { now: RouteRange; next: RouteRange } {
  const [now, next] = [current, option].map((route): RouteRange => ({
    route,
    loKm: 0,
    hiKm: route.point_distances_m[route.point_distances_m.length - 1] / 1000,
  }));
  const spans = overlaySpans(now, next, false);
  const lengthOf = (span: OverlaySpan | undefined) => (span?.same === true ? span.width : 0);
  const [head, tail] = [lengthOf(spans[0]), lengthOf(spans.at(-1))];
  const apart = overlayWidth(spans) - head - tail;
  if (apart <= 0) return { now, next };
  const context = Math.max(CONTEXT_MIN_KM, apart * CONTEXT_RATIO);
  const start = Math.min(next.loKm + Math.max(0, head - context), ...keep.map(({ startKm }) => startKm));
  const end = Math.max(next.hiKm - Math.max(0, tail - context), ...keep.map(({ endKm }) => endKm));
  // 道の途中で切ると2本の道の並びを比べられないので、道の境まで広げる。
  const kms = routeEdgeKms(option);
  const loKm = Math.max(next.loKm, kms.findLast((km) => km <= start) ?? next.loKm);
  const hiKm = Math.min(next.hiKm, kms.find((km) => km >= end) ?? next.hiKm);
  return {
    now: { ...now, loKm: now.loKm + loKm - next.loKm, hiKm: now.hiKm - (next.hiKm - hiKm) },
    next: { ...next, loKm, hiKm },
  };
}

/** ルートの区間を、横軸の区切りごとに切って返す。 */
function overlayPieces(
  spans: readonly OverlaySpan[],
  side: "now" | "next",
  { route, loKm, hiKm }: RouteRange,
  turned: boolean,
): { segment: RouteSegmentDetail; x: number; end: number }[] {
  const segments = routeStretches(route.segments).map(({ segment, startKm, endKm }) =>
    turned ? { segment, from: hiKm - endKm, to: hiKm - startKm } : { segment, from: startKm - loKm, to: endKm - loKm },
  );
  return spans.flatMap((span) =>
    segments.flatMap(({ segment, from, to }) => {
      const a = Math.max(from, span[side][0]);
      const b = Math.min(to, span[side][1]);
      return b <= a ? [] : [{ segment, x: span.x + a - span[side][0], end: span.x + b - span[side][0] }];
    }),
  );
}

/** 負荷の帯の1つ。`differs`は、もう1本のルートと負荷の色が違う（か、もう1本に道が無い）所か。 */
interface LoadBlock {
  readonly side: "now" | "next";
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
  now: RouteRange | null,
  next: RouteRange,
  turned: boolean,
  colorOf: (segment: RouteSegmentDetail, secondsPerKm: number) => string | undefined,
): LoadBlock[] {
  const total = overlayWidth(spans);
  const least = total * LOAD_MIN_RATIO;
  const pieces = {
    now: now === null ? [] : overlayPieces(spans, "now", now, turned),
    next: overlayPieces(spans, "next", next, false),
  };
  // 逆に回る候補は同じ道でも登りと下りで負荷が変わり、違う所も細かく散るので、道の違いでは区切らない。
  const groups = turned ? [{ same: false, x: 0, width: total }] : spans;
  const cells = groups.flatMap(({ same, x, width }) => {
    const end = x + width;
    const cuts = [x];
    for (const cut of [...pieces.now, ...pieces.next].flatMap((piece) => [piece.x, piece.end]).sort((a, b) => a - b))
      if (cut - cuts[cuts.length - 1] >= least && end - cut >= least) cuts.push(cut);
    return cuts.map((from, i) => ({ same, from, to: cuts[i + 1] ?? end }));
  });
  const blockOf = (side: "now" | "next", from: number, to: number): LoadBlock | null => {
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
    const [a, b] = [blockOf("now", from, to), blockOf("next", from, to)];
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
