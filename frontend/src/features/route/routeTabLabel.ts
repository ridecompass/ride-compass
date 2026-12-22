import { translate } from "@/i18n/config";
import type { RouteCandidate } from "@/types/route";

// 候補の一覧の並び・群・名前を組み立てる純関数。
//
// 生成した候補の名前（番号）はbackendが返したおすすめの順で振り、並べ替えても名前は変えない。

/** 一覧の群。並びは生成した候補 → 合成で、群が変わる所に区切りの線を引く。 */
type RouteListGroup = "generated" | "spliced";

/** 生成した候補の並べ方。`recommended`はbackendが返したおすすめの順、ほかは`candidateMeasure`の小さい順。 */
export type CandidateSort = "recommended" | "duration" | "burden" | "distance";
type CandidateMeasure = Exclude<CandidateSort, "recommended">;

type MeasuredRoute = Pick<RouteCandidate, "distance_km" | "estimated_duration_seconds" | "penalty">;

/**
 * 並べ方ごとの、小さいほど前に置く値（無ければ null）。距離は、周回で頼んだ距離（`distanceGoalKm`）があればそこからの差、
 * 無ければ距離そのもの（目的地へ行く経路は短い順）。
 */
export function candidateMeasure(
  measure: CandidateMeasure,
  route: MeasuredRoute,
  distanceGoalKm: number | null,
): number | null {
  switch (measure) {
    case "duration":
      return route.estimated_duration_seconds;
    case "burden":
      return route.penalty.burden_seconds;
    case "distance":
      return distanceGoalKm === null ? route.distance_km : Math.abs(route.distance_km - distanceGoalKm);
  }
}

/** おすすめの順（backend の`domain/route_search.py: candidate_order`）が1kmあたりの費用で比べる形か。周回はそう、目的地へ行く経路は費用の合計で比べる。 */
export function ordersPerKm(kind: RouteCandidate["kind"]): boolean {
  return kind === "loop";
}

/** 距離で並べるときの基準: 生成した候補が周回なら頼んだ距離（近い順）、それ以外は null（短い順）。 */
export function distanceGoalOf(generated: readonly Pick<RouteCandidate, "kind">[], requestedKm: number | null) {
  return generated.length > 0 && generated.every((route) => route.kind === "loop") ? requestedKm : null;
}

/** 一覧の1行。`name`はそのルートを指す名前（カードと地図の札に出し、「元のルートとの違い」の元の名前にも使う）。 */
interface RouteListEntry<T> {
  route: T;
  group: RouteListGroup;
  name: string;
}

/**
 * 「ルートの候補」の一覧の並びと名前。
 *
 * 生成した候補におすすめの順で1から「候補N」と番号を振って`sort`の順に並べ、合成で作ったルートを作った順に「組み合わせN」で続ける。
 * 値の同じ候補と値の無い候補は、おすすめの順のまま後ろへ置く。
 */
export function routeListEntries<T extends MeasuredRoute>(
  generated: readonly T[],
  edits: readonly { route: T; number: number }[],
  sort: CandidateSort = "recommended",
  distanceGoalKm: number | null = null,
): RouteListEntry<T>[] {
  const numbered = generated.map((route, index) => ({
    route,
    group: "generated" as const,
    name: translate("route.tabLabel.generated", { number: String(index + 1) }),
  }));
  if (sort !== "recommended") {
    const valueOf = (route: T) => candidateMeasure(sort, route, distanceGoalKm) ?? Infinity;
    numbered.sort((a, b) => valueOf(a.route) - valueOf(b.route));
  }
  const spliced = edits.map(({ route, number }) => ({
    route,
    group: "spliced" as const,
    name: translate("route.tabLabel.spliced", { number: String(number) }),
  }));
  return [...numbered, ...spliced];
}
