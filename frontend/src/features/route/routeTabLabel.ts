import type { RouteCandidate } from "@/types/route";

// 候補の一覧の並び・群・名前を組み立てる純関数。
//
// 生成した候補の名前（A・B…）はbackendが返したおすすめの順で振り、並べ替えても名前は変えない。

/** 一覧の群。並びは生成した候補 → 編集で作ったルートで、群が変わる所に区切りの線を引く。 */
type RouteListGroup = "generated" | "edited";

/** 生成した候補の並べ方。`recommended`はbackendが返したおすすめの順、ほかは`candidateMeasure`の小さい順。 */
export type CandidateSort = "recommended" | "duration" | "burden" | "distance";
type CandidateMeasure = Exclude<CandidateSort, "recommended">;

type MeasuredRoute = Pick<RouteCandidate, "id" | "distance_km" | "estimated_duration_seconds" | "penalty">;

/**
 * 並べ方ごとの、小さいほど前に置く値。距離は、周回で頼んだ距離（`distanceGoalKm`）があればそこからの差、
 * 無ければ距離そのもの（目的地へ行く経路は短い順）。
 */
export function candidateMeasure(
  measure: CandidateMeasure,
  route: Omit<MeasuredRoute, "id">,
  distanceGoalKm: number | null,
): number {
  switch (measure) {
    case "duration":
      return route.estimated_duration_seconds;
    case "burden":
      return route.penalty.burden_seconds;
    case "distance":
      return distanceGoalKm === null ? route.distance_km : Math.abs(route.distance_km - distanceGoalKm);
  }
}

/** `entries`を`sort`の順に並べる。おすすめの順と値の同じ候補は、渡した順のまま。 */
export function sortedCandidates<T extends { readonly route: Omit<MeasuredRoute, "id"> }>(
  entries: readonly T[],
  sort: CandidateSort,
  distanceGoalKm: number | null,
): readonly T[] {
  if (sort === "recommended") return entries;
  const valueOf = ({ route }: T) => candidateMeasure(sort, route, distanceGoalKm);
  return [...entries].sort((a, b) => valueOf(a) - valueOf(b));
}

/** 距離で並べるときの基準: 生成した候補が周回なら頼んだ距離（近い順）、それ以外は null（短い順）。 */
export function distanceGoalOf(generated: readonly Pick<RouteCandidate, "kind">[], requestedKm: number | null) {
  return generated.length > 0 && generated.every((route) => route.kind === "loop") ? requestedKm : null;
}

/** おすすめの順で`index`番目（0から）の候補の名前。地図の札とカードに入る短さにし、難所・変更した所の番号の丸と見分けるため、数字でなく字で振る。 */
export function candidateName(index: number): string {
  return String.fromCharCode("A".charCodeAt(0) + index);
}

/** 一覧の1行。`name`はそのルートを指す名前（カードと地図の札に出し、編集で作ったルートの元との差にも使う）。 */
interface RouteListEntry<T> {
  route: T;
  group: RouteListGroup;
  name: string;
}

/**
 * 「ルートの候補」の一覧の並びと名前。
 *
 * 生成した候補におすすめの順で名前（`candidateName`）を振って`sort`の順に並べ、編集で作ったルートを作った順に続ける。編集で作った
 * ルートの名前は、たどった元の候補の名前に、その候補から作った順の番号を付ける（例: `A-1`）。
 * 値の同じ候補と値の無い候補は、おすすめの順のまま後ろへ置く。
 */
export function routeListEntries<T extends MeasuredRoute>(
  generated: readonly T[],
  edits: readonly { route: T; originId: string }[],
  sort: CandidateSort = "recommended",
  distanceGoalKm: number | null = null,
): RouteListEntry<T>[] {
  const numbered = generated.map((route, index) => ({
    route,
    group: "generated" as const,
    name: candidateName(index),
  }));
  // ルートごとの、たどった元の候補の名前。編集は元より後ろに並ぶので、前から順に引ける。
  const roots = new Map(generated.map((route, index) => [route.id, candidateName(index)]));
  const counts = new Map<string, number>();
  const edited = edits.map(({ route, originId }) => {
    const origin = roots.get(originId) ?? "";
    const count = (counts.get(origin) ?? 0) + 1;
    roots.set(route.id, origin);
    counts.set(origin, count);
    return { route, group: "edited" as const, name: `${origin}-${count}` };
  });
  return [...sortedCandidates(numbered, sort, distanceGoalKm), ...edited];
}
