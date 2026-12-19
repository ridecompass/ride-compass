import type { PlanePoint } from "@/lib/localPlane";

import { TURN_SHAPE_REACH_M, type TurnShape } from "./turnShape";

/** 絵の一辺（単位）。 */
export const VIEW = 48;
/** ルートの線の太さ（単位）。 */
export const ROUTE_STROKE = 6;
/** ルートの線の丸い端と縁の間に空ける幅（単位）。 */
const EDGE_MARGIN = 0.5;
/** 交差点を真ん中に置いたとき、手前と先の端がどの向きへ伸びても縁の内に収まる1mの長さ（単位）。拡大の倍率の基準。 */
const BASE_UNITS_PER_M = (VIEW / 2 - ROUTE_STROKE / 2 - EDGE_MARGIN) / TURN_SHAPE_REACH_M;
/** 拡大の倍率の上限。ルートの端の近くで手前・先が短い曲がる所を、大きくしすぎない。 */
export const MAX_ZOOM = 3;
/** ルートの線を進む向きの左へずらす幅（単位）。同じ道を引き返すUターンが、行きと帰りの間の空いた2本の線に見えるよう、線の太さの半分より広くする。 */
const LEFT_SHIFT = 4;
/** 矢じりの長さと幅の半分（単位）。長さはルートの最後の区切りより長くしない（付け根が道から外れない）。 */
const HEAD_LENGTH = 10;
const HEAD_HALF_WIDTH = 8;
/** 縮尺を探す二分探索の回数。 */
const SEARCH_STEPS = 30;

/**
 * 絵の単位（`y`は下が正）で描くもの。`zoom`は、交差点を真ん中に置いて手前と先の端がどの向きへ伸びても収まる縮尺に対する倍率。
 * `otherRoads`はほかの道ごとの、交差点から枠の縁までの線。
 */
export interface TurnArrowLayout {
  line: PlanePoint[];
  head: PlanePoint[];
  crossing: PlanePoint;
  otherRoads: [PlanePoint, PlanePoint][];
  zoom: number;
}

function same(a: PlanePoint, b: PlanePoint): boolean {
  return a.x === b.x && a.y === b.y;
}

function unit(from: PlanePoint, to: PlanePoint): PlanePoint {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  return { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
}

/** 絵の単位の線`points`を、進む向きの左へ`LEFT_SHIFT`ずらす。点の向きは、その点の前後の辺の向きを均したもの。 */
// 地図のライブラリの線のずらし（`line-offset`）は地図の上の線にだけ効き、この絵（SVG）には使えないので自前で持つ。
function shiftLeft(points: readonly PlanePoint[]): PlanePoint[] {
  const line = points.filter((point, i) => i === 0 || !same(point, points[i - 1]));
  if (line.length < 2) return line;
  return line.map((point, i) => {
    const incoming = i > 0 ? unit(line[i - 1], point) : null;
    const outgoing = i < line.length - 1 ? unit(point, line[i + 1]) : null;
    const sum = { x: (incoming?.x ?? 0) + (outgoing?.x ?? 0), y: (incoming?.y ?? 0) + (outgoing?.y ?? 0) };
    const length = Math.hypot(sum.x, sum.y);
    const along = length === 0 ? (incoming ?? outgoing)! : { x: sum.x / length, y: sum.y / length };
    // 絵の単位は`y`が下向きなので、進む向き(x, y)の左は(y, -x)。
    return { x: point.x + along.y * LEFT_SHIFT, y: point.y - along.x * LEFT_SHIFT };
  });
}

/** 1mを`unitsPerM`単位にし、交差点を原点に置いたルートの線と矢じり。 */
function routeAt(shape: TurnShape, unitsPerM: number): { line: PlanePoint[]; head: PlanePoint[] } {
  const toView = ({ x, y }: PlanePoint): PlanePoint => ({ x: x * unitsPerM, y: -y * unitsPerM });
  const before = shiftLeft(shape.before.map(toView));
  const after = shiftLeft(shape.after.map(toView));
  const line = [...before, ...after];
  const tip = after.at(-1);
  const behindTip = after.at(-2);
  if (tip === undefined || behindTip === undefined) return { line, head: [] };
  const forward = unit(behindTip, tip);
  const length = Math.min(HEAD_LENGTH, Math.hypot(tip.x - behindTip.x, tip.y - behindTip.y));
  const base = { x: tip.x - forward.x * length, y: tip.y - forward.y * length };
  // 線は矢じりの付け根で止め、丸い端が矢じりの先から覗かないようにする。
  line[line.length - 1] = base;
  const head = [
    tip,
    { x: base.x + forward.y * HEAD_HALF_WIDTH, y: base.y - forward.x * HEAD_HALF_WIDTH },
    { x: base.x - forward.y * HEAD_HALF_WIDTH, y: base.y + forward.x * HEAD_HALF_WIDTH },
  ];
  return { line, head };
}

interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** ルートの線（丸い端と角を含む太さ）と矢じりが占める範囲。描くものが無ければ`null`。 */
function boxOf({ line, head }: { line: PlanePoint[]; head: PlanePoint[] }): Box | null {
  const r = ROUTE_STROKE / 2;
  const corners = [
    ...line.flatMap(({ x, y }) => [
      { x: x - r, y: y - r },
      { x: x + r, y: y + r },
    ]),
    ...head,
  ];
  if (corners.length === 0) return null;
  const xs = corners.map(({ x }) => x);
  const ys = corners.map(({ y }) => y);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

function fits(box: Box): boolean {
  const room = VIEW - 2 * EDGE_MARGIN;
  return box.maxX - box.minX <= room && box.maxY - box.minY <= room;
}

/** 交差点`crossing`から向き`deg`（上から時計回りの度）へ伸ばし、枠の縁で切った線。 */
function toEdge(crossing: PlanePoint, deg: number): [PlanePoint, PlanePoint] {
  const rad = (deg * Math.PI) / 180;
  const along = { x: Math.sin(rad), y: -Math.cos(rad) };
  const reaches = (["x", "y"] as const)
    .filter((axis) => Math.abs(along[axis]) > 1e-9)
    .map((axis) => ((along[axis] > 0 ? VIEW : 0) - crossing[axis]) / along[axis]);
  const reach = Math.max(0, Math.min(...reaches));
  return [crossing, { x: crossing.x + along.x * reach, y: crossing.y + along.y * reach }];
}

/**
 * 曲がる所の絵の配置。ルートの線と矢じりが枠に収まる一番大きい縮尺（倍率`MAX_ZOOM`まで）を選び、その範囲を枠の真ん中に置く。
 * 線の太さ・矢じり・左へのずらしは絵の単位で決まっていて、縮尺で太らない。
 */
export function turnArrowLayout(shape: TurnShape): TurnArrowLayout {
  // 縮尺0では線と矢じりが絵の単位の大きさだけになって収まり、縮尺を上げるほど範囲は広がるので、収まる縮尺の端を二分探索で求める。
  let low = 0;
  let high = MAX_ZOOM * BASE_UNITS_PER_M;
  const atHigh = boxOf(routeAt(shape, high));
  if (atHigh === null || fits(atHigh)) {
    low = high;
  } else {
    for (let step = 0; step < SEARCH_STEPS; step++) {
      const middle = (low + high) / 2;
      if (fits(boxOf(routeAt(shape, middle))!)) low = middle;
      else high = middle;
    }
  }
  const unitsPerM = low;
  const route = routeAt(shape, unitsPerM);
  const box = boxOf(route);
  const offset =
    box === null
      ? { x: VIEW / 2, y: VIEW / 2 }
      : { x: VIEW / 2 - (box.minX + box.maxX) / 2, y: VIEW / 2 - (box.minY + box.maxY) / 2 };
  const move = ({ x, y }: PlanePoint): PlanePoint => ({ x: x + offset.x, y: y + offset.y });
  const crossing = move({ x: 0, y: 0 });
  return {
    line: route.line.map(move),
    head: route.head.map(move),
    crossing,
    otherRoads: shape.otherRoadsDeg.map((deg) => toEdge(crossing, deg)),
    zoom: unitsPerM / BASE_UNITS_PER_M,
  };
}
