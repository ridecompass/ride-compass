/**
 * 道指定: 地図に描いた線を今のルートに当て、その前後を結ぶ道を生成に頼む要求と、返った候補から今と違う道の区間を取り出す。
 * 道を決めるのは生成で、ここは探す範囲と、見せる候補の選び方だけを持つ。
 */
import { buildGenerateRequest, type GenerationInput } from "@/features/route/generationRequest";
import type { RouteStretch } from "@/features/route/pairedStretches";
import { haversineKm } from "@/lib/geoDistance";
import { routeClock } from "@/lib/routeClock";
import { routeEdgeKms } from "@/lib/routeDistance";
import type { Coordinates, RideBand, RouteCandidate, RouteGenerateRequest } from "@/types/route";

/** 並べる候補の数。 */
export const MAX_DETOURS = 3;
/** 描いた所の手前と先に取る余白（km）。替わり始める所を生成が選べるようにする。 */
const MARGIN_KM = 0.8;
/** 1回に頼む本数。今と同じ道や、描いた所を通らない道が混ざるので、並べる数より多く頼む。 */
const ROUTES_PER_REQUEST = 5;
/** 描いた線を「通った」と数える近さ（描いた幅に対する割合と、下限km）と、候補に残す通った割合。 */
const REACH_RATIO = 0.8;
const REACH_MIN_KM = 0.12;
const MIN_COVERAGE = 0.3;
/** もう出した道と、長さでこの割合以上同じなら、別の道として並べない。 */
const SAME_RATIO = 0.8;
/** 経由させる点の、描いた線の上の位置（始まりを0、終わりを1とする）。先頭から順に、候補が足りる所まで試す。 */
const VIA_POSITIONS = [0.5, 0.1, 0.9] as const;
/** ルートに当てるとき、描いた線とルートの範囲の長さの違い（km）に掛ける重み。同じ道を行き帰りする所で、近い方の範囲を選ぶ。 */
const LENGTH_WEIGHT = 0.15;

/** 描いた線を当てた、今のルートの探す範囲。 */
export interface DrawnSearch {
  /** 範囲の始まりと終わりの、Edgeの境界の番号。 */
  readonly start: number;
  readonly end: number;
  /** 描いた線を、走る向きにそろえたもの。 */
  readonly band: RideBand;
}

/** 今のルートと別の道を通る区間1つ。`from`〜`to`は、替わる今のルートのEdgeの範囲（終わりを含まない）。 */
export interface Detour {
  readonly from: number;
  readonly to: number;
  readonly edgeIds: readonly string[];
}

const pointAt = (route: RouteCandidate, boundary: number): Coordinates => {
  const [longitude, latitude] = route.geometry.coordinates[route.edge_point_offsets[boundary]];
  return { longitude, latitude };
};

const lengthKm = (line: readonly Coordinates[]) =>
  line.reduce((sum, point, i) => (i === 0 ? 0 : sum + haversineKm(line[i - 1], point)), 0);

/** 描いた線を今のルートに当て、探す範囲を決める。描いた向きは問わない。描いた所の外にある、もう変更した所`changed`には踏み込まない
 * （余白に入ると、そこまで引き直して、前の変更を消してしまう）。 */
export function drawnSearchOn(route: RouteCandidate, drawn: RideBand, changed: readonly RouteStretch[]): DrawnSearch {
  const boundaries = route.edge_point_offsets.map((_, i) => pointAt(route, i));
  const kms = routeEdgeKms(route);
  const drawnKm = lengthKm(drawn.path);
  let best = { score: Infinity, a: 0, b: 1, path: drawn.path };
  for (const path of [drawn.path, [...drawn.path].reverse()]) {
    const toStart = boundaries.map((point) => haversineKm(point, path[0]));
    const toEnd = boundaries.map((point) => haversineKm(point, path[path.length - 1]));
    for (let a = 0; a < boundaries.length - 1; a += 1) {
      if (toStart[a] >= best.score) continue;
      for (let b = a + 1; b < boundaries.length; b += 1) {
        const score = toStart[a] + toEnd[b] + LENGTH_WEIGHT * Math.abs(kms[b] - kms[a] - drawnKm);
        if (score < best.score) best = { score, a, b, path };
      }
    }
  }
  const after = kms.findIndex((km) => km >= kms[best.b] + MARGIN_KM);
  // 描いた線の端は変更した所の中へ少し食い込んで当たりうるので、前か後ろかは変更した所の真ん中で決める。
  const middle = ({ start, end }: RouteStretch) => (kms[start] + kms[end]) / 2;
  const before = changed.filter((stretch) => middle(stretch) <= kms[best.a] && stretch.end < best.b);
  const behind = changed.filter((stretch) => middle(stretch) >= kms[best.b] && stretch.start > best.a);
  return {
    start: Math.max(
      0,
      kms.findLastIndex((km) => km <= kms[best.a] - MARGIN_KM),
      ...before.map(({ end }) => end),
    ),
    end: Math.min(after < 0 ? kms.length - 1 : after, ...behind.map(({ start }) => start)),
    band: { ...drawn, path: best.path },
  };
}

/** 探す範囲の始まりから終わりまでを、描いた線の上の点を通って結ぶ道を頼む要求。経由させる点の違うものを、試す順に並べる。 */
export function drawnRequests(
  basis: GenerationInput,
  route: RouteCandidate,
  { start, end, band }: DrawnSearch,
): RouteGenerateRequest[] {
  const enteredAt = routeClock(route)?.(routeEdgeKms(route)[start]);
  return VIA_POSITIONS.map((position) =>
    buildGenerateRequest({
      ...basis,
      origin: pointAt(route, start),
      destination: pointAt(route, end),
      waypoints: [band.path[Math.round((band.path.length - 1) * position)]],
      rideBands: [band],
      distanceKm: null,
      maxRoutes: ROUTES_PER_REQUEST,
      startTime: enteredAt === undefined ? basis.startTime : new Date(enteredAt),
    }),
  );
}

/** 線の点の間を4つに分ける。点の間が空いた線どうしでも、近さを点で比べられるようにする。 */
const densified = (line: readonly Coordinates[]): Coordinates[] =>
  line.flatMap((point, i) =>
    i === 0
      ? [point]
      : [0.25, 0.5, 0.75, 1].map((t) => ({
          longitude: line[i - 1].longitude + (point.longitude - line[i - 1].longitude) * t,
          latitude: line[i - 1].latitude + (point.latitude - line[i - 1].latitude) * t,
        })),
  );

/** 描いた線のうち、候補`route`が近くを通る割合。 */
function coverage({ path, widthM }: RideBand, route: RouteCandidate): number {
  const reachKm = Math.max(REACH_MIN_KM, (widthM / 1000) * REACH_RATIO);
  const drawn = densified(path);
  const points = densified(route.geometry.coordinates.map(([longitude, latitude]) => ({ longitude, latitude })));
  return drawn.filter((at) => points.some((point) => haversineKm(point, at) < reachKm)).length / drawn.length;
}

/** 返った候補`answers`から、描いた所を通る今と違う道をおすすめの順に取り出し、`found`に足りない分だけ足す。 */
export function withDetours(
  found: readonly Detour[],
  answers: readonly RouteCandidate[],
  route: RouteCandidate,
  { start, end, band }: DrawnSearch,
): Detour[] {
  const detours = [...found];
  for (const answer of [...answers].sort((a, b) => a.cost_seconds - b.cost_seconds)) {
    if (detours.length === MAX_DETOURS) break;
    const count = answer.edge_ids.length;
    // 端の点を通れる道へ寄せた候補は、今のルートへつなげない。
    if (answer.node_ids[0] !== route.node_ids[start] || answer.node_ids[count] !== route.node_ids[end]) continue;
    let head = 0;
    while (head < count && start + head < end && answer.edge_ids[head] === route.edge_ids[start + head]) head += 1;
    let tail = 0;
    while (
      tail < count - head &&
      end - tail > start + head &&
      answer.edge_ids[count - 1 - tail] === route.edge_ids[end - 1 - tail]
    )
      tail += 1;
    const edgeIds = answer.edge_ids.slice(head, count - tail);
    if (edgeIds.length === 0 || coverage(band, answer) < MIN_COVERAGE) continue;
    const kms = routeEdgeKms(answer);
    const lengthOf = (counted: (id: string) => boolean) =>
      edgeIds.reduce((sum, id, i) => (counted(id) ? sum + kms[head + i + 1] - kms[head + i] : sum), 0);
    const total = lengthOf(() => true);
    if (detours.some((other) => lengthOf((id) => other.edgeIds.includes(id)) >= SAME_RATIO * total)) continue;
    detours.push({ from: start + head, to: end - tail, edgeIds });
  }
  return detours;
}
