import { translate } from "@/i18n/config";
import { ROUTE_FIGURES, type RouteFigure } from "@/features/route/routeFigures";
import type { RouteCandidate } from "@/types/route";

// 候補の一覧の並び・群・名前を組み立てる純関数。
//
// 生成した候補の名前（番号）はbackendが返したおすすめの順で振り、並べ替えても名前は変えない。

/** 一覧の群。並びは生成した候補 → 合成で、群が変わる所に区切りの線を引く。 */
export type RouteListGroup = "generated" | "spliced";

/** 生成した候補の並べ方。`recommended`はbackendが返したおすすめの順、ほかはその値の小さい順。 */
export type CandidateSort = "recommended" | RouteFigure;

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
export function routeListEntries<
  T extends Pick<RouteCandidate, "distance_km" | "estimated_duration_seconds" | "penalty">,
>(
  generated: readonly T[],
  edits: readonly { route: T; number: number }[],
  sort: CandidateSort = "recommended",
): RouteListEntry<T>[] {
  const numbered = generated.map((route, index) => ({
    route,
    group: "generated" as const,
    name: translate("route.tabLabel.generated", { number: String(index + 1) }),
  }));
  if (sort !== "recommended") {
    const valueOf = (route: T) => ROUTE_FIGURES[sort](route as unknown as RouteCandidate) ?? Infinity;
    numbered.sort((a, b) => valueOf(a.route) - valueOf(b.route));
  }
  const spliced = edits.map(({ route, number }) => ({
    route,
    group: "spliced" as const,
    name: translate("route.tabLabel.spliced", { number: String(number) }),
  }));
  return [...numbered, ...spliced];
}
