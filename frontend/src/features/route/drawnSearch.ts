/**
 * 道指定: 地図に描いた線を今のルートに当て、その前後を結ぶ道を生成に頼む要求と、返った候補から今と違う道の区間を取り出す。
 * 道を決めるのは生成で、ここは探す範囲と、見せる候補の選び方だけを持つ。
 */
import { buildGenerateRequest, type GenerationInput } from "@/features/route/generationRequest";
import type { RouteStretch } from "@/features/route/pairedStretches";
import { haversineKm } from "@/lib/geoDistance";
import { projectOnEdge } from "@/lib/localPlane";
import { routeClock } from "@/lib/routeClock";
import { routeEdgeKms } from "@/lib/routeDistance";
import type { Coordinates, RideBand, RouteCandidate, RouteGenerateRequest } from "@/types/route";

/** 並べる候補の数。 */
export const MAX_DETOURS = 3;
/** 描いた所の手前と先に取る余白（km）。替わり始める所を生成が選べるようにする。 */
const MARGIN_KM = 0.8;
/** 1回に頼む本数。今と同じ道や、描いた所を通らない道が混ざるので、並べる数より多く頼む。 */
const ROUTES_PER_REQUEST = 5;
/** 描いた線を「通った」と数える近さ（描いた幅に対する割合と、下限m）と、候補に残す通った割合。 */
const REACH_RATIO = 0.8;
const REACH_MIN_M = 120;
const MIN_COVERAGE = 0.5;
/** 描いた所の今の道と入れ替わると数える、替わる長さの割合。これより短ければ、今の道を残して寄り道の輪を足す道になる。 */
const MIN_REPLACED = 0.5;
/** もう出した道と、長さでこの割合以上同じなら、別の道として並べない。 */
const SAME_RATIO = 0.8;
/** 経由させる点の、描いた線の上の位置（始まりを0、終わりを1とする）。先頭から順に、候補が足りる所まで試す。 */
const VIA_POSITIONS = [0.5, 0.1, 0.9] as const;
/** ルートに当てるとき、描いた線とルートの範囲の長さの違い（km）に掛ける重み。同じ道を行き帰りする所で、近い方の範囲を選ぶ。 */
const LENGTH_WEIGHT = 0.15;
/** 指で描いた線の端が、ルートに当てた所からずれうる長さ（km）。 */
const SLACK_KM = 0.1;

/** 描いた線を当てた、今のルートの探す範囲。 */
export interface DrawnSearch {
  /** 範囲の始まりと終わりの、Edgeの境界の番号。 */
  readonly start: number;
  readonly end: number;
  /** 描いた線が当たった所。 */
  readonly along: RouteStretch;
  /** 描いた線を、走る向きにそろえたもの。 */
  readonly band: RideBand;
}

/** 今のルートと別の道を通る区間1つ。`from`〜`to`は、替わる今のルートのEdgeの範囲（終わりを含まない）。 */
export interface Detour {
  readonly from: number;
  readonly to: number;
  readonly edgeIds: readonly string[];
  /** 描いた所の今の道と入れ替わるか（今の道を残して寄り道の輪を足すだけなら、falseになる）。 */
  readonly swaps: boolean;
}

const pointAt = (route: RouteCandidate, boundary: number): Coordinates => {
  const [longitude, latitude] = route.geometry.coordinates[route.edge_point_offsets[boundary]];
  return { longitude, latitude };
};

const lengthKm = (line: readonly Coordinates[]) =>
  line.reduce((sum, point, i) => (i === 0 ? 0 : sum + haversineKm(line[i - 1], point)), 0);

/** 描いた線の両端と長さが、ルートの範囲からどれだけ離れているか（km）。 */
const misfit = (toStart: number, toEnd: number, lengthGapKm: number) =>
  toStart + toEnd + LENGTH_WEIGHT * Math.abs(lengthGapKm);

/**
 * 描いた線を今のルートに当て、探す範囲を決める。描いた向きは問わない。周回の出発地をまたいで描いた線は1つの範囲に当たらないので、
 * nullを返す。描いた所の外にある、そのまま残す所`kept`（もう変更した所・経由地）には踏み込まない（余白に入ると、そこまで引き直して
 * しまう）。
 */
export function drawnSearchOn(
  route: RouteCandidate,
  drawn: RideBand,
  kept: readonly RouteStretch[],
): DrawnSearch | null {
  const boundaries = route.edge_point_offsets.map((_, i) => pointAt(route, i));
  const kms = routeEdgeKms(route);
  const last = kms.length - 1;
  const drawnKm = lengthKm(drawn.path);
  const loops = route.node_ids[0] === route.node_ids[last];
  let best = { score: Infinity, a: 0, b: 1, path: drawn.path };
  let across = Infinity;
  for (const path of [drawn.path, [...drawn.path].reverse()]) {
    const toStart = boundaries.map((point) => haversineKm(point, path[0]));
    const toEnd = boundaries.map((point) => haversineKm(point, path[path.length - 1]));
    for (let a = 0; a < last; a += 1) {
      for (let b = a + 1; b <= last; b += 1) {
        const insideKm = kms[b] - kms[a];
        const score = misfit(toStart[a], toEnd[b], insideKm - drawnKm);
        if (score < best.score) best = { score, a, b, path };
        if (loops) across = Math.min(across, misfit(toStart[b], toEnd[a], kms[last] - insideKm - drawnKm));
      }
    }
  }
  if (across + SLACK_KM < best.score) return null;
  const { a, b, path } = best;
  const after = kms.findIndex((km) => km >= kms[b] + MARGIN_KM);
  // 描いた線の端は、残す所の中へ少し食い込んで当たりうる。それより深く重なっていれば、そこを引き直すために描いたと読む。
  const before = kept.filter(({ start, end }) => start <= a && end < b && kms[end] <= kms[a] + SLACK_KM);
  const behind = kept.filter(({ start, end }) => end >= b && start > a && kms[start] >= kms[b] - SLACK_KM);
  return {
    start: Math.max(
      0,
      kms.findLastIndex((km) => km <= kms[a] - MARGIN_KM),
      ...before.map(({ end }) => end),
    ),
    end: Math.min(after < 0 ? last : after, ...behind.map(({ start }) => start)),
    along: { start: a, end: b },
    band: { ...drawn, path },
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

/** 描いた線`band`のうち、道`line`が近くを通る割合。 */
function coverage({ path, widthM }: RideBand, line: readonly GeoJSON.Position[]): number {
  const reachM = Math.max(REACH_MIN_M, widthM * REACH_RATIO);
  const passed = path.filter(({ longitude, latitude }) =>
    line.some(
      ([lng, lat], i) =>
        i > 0 && projectOnEdge([longitude, latitude], [line[i - 1][0], line[i - 1][1]], [lng, lat]).offsetM < reachM,
    ),
  );
  return passed.length / path.length;
}

/**
 * 返った候補`answers`から、今と違う道で描いた所を通るものを、描いた所の今の道と入れ替わるものを先に、おすすめの順で取り出す。ほとんど
 * 同じ道は1つにまとめる。
 */
export function detoursIn(
  answers: readonly RouteCandidate[],
  route: RouteCandidate,
  { start, end, along, band }: DrawnSearch,
): Detour[] {
  const nowKms = routeEdgeKms(route);
  const found = answers.flatMap((answer) => {
    const count = answer.edge_ids.length;
    // 端の点を通れる道へ寄せた候補は、今のルートへつなげない。
    if (answer.node_ids[0] !== route.node_ids[start] || answer.node_ids[count] !== route.node_ids[end]) return [];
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
    const offsets = answer.edge_point_offsets;
    // 描いた所の近くには今の道もあるので、今と違う道だけで測る。
    const line = answer.geometry.coordinates.slice(offsets[head], offsets[count - tail] + 1);
    if (edgeIds.length === 0 || coverage(band, line) < MIN_COVERAGE) return [];
    const [from, to] = [start + head, end - tail];
    const replacedKm = Math.max(0, nowKms[Math.min(to, along.end)] - nowKms[Math.max(from, along.start)]);
    const swaps = replacedKm >= MIN_REPLACED * (nowKms[along.end] - nowKms[along.start]);
    const kms = routeEdgeKms(answer).slice(head);
    return [{ detour: { from, to, edgeIds, swaps }, kms, cost: answer.cost_seconds }];
  });
  const detours: Detour[] = [];
  for (const { detour, kms } of found.sort(
    (a, b) => Number(b.detour.swaps) - Number(a.detour.swaps) || a.cost - b.cost,
  )) {
    const total = kms[detour.edgeIds.length] - kms[0];
    const sharedKm = (other: Detour) =>
      detour.edgeIds.reduce((sum, id, i) => (other.edgeIds.includes(id) ? sum + kms[i + 1] - kms[i] : sum), 0);
    if (!detours.some((other) => sharedKm(other) >= SAME_RATIO * total)) detours.push(detour);
  }
  return detours;
}
