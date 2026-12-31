import type { RouteCandidate } from "@/types/route";

// 候補の一覧の並び・群・名前を組み立てる純関数。
//
// 生成した候補の名前（A・B…）は届いた順に振り、並べ替えても名前は変えない。

/** 生成した候補の並べ方。`recommended`はbackendが付けた並べた値（`order`）の小さい順、ほかは`candidateMeasure`の小さい順。 */
export type CandidateSort = "recommended" | "duration" | "burden" | "distance";
type CandidateMeasure = Exclude<CandidateSort, "recommended">;

type MeasuredRoute = Pick<RouteCandidate, "id" | "distance_km" | "estimated_duration_seconds" | "penalty" | "order">;

/**
 * 並べ方ごとの、小さいほど前に置く値。距離は、周回で頼んだ距離（`distanceGoalKm`）があればそこからの差、
 * 無ければ距離そのもの（目的地へ行く経路は短い順）。
 */
function candidateMeasure(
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

/** 届いた順で`index`番目（0から）の候補の名前。A〜Zの次はAA・AB…と表計算の列の名前のように数え、地図の札とカードに入る短さにする。 */
export function candidateName(index: number): string {
  const letter = String.fromCharCode("A".charCodeAt(0) + (index % 26));
  return index < 26 ? letter : candidateName(Math.floor(index / 26) - 1) + letter;
}

/** 一覧の1行。`name`はそのルートを指す名前（カードと地図の札に出し、編集で作ったルートの元との差にも使う）、`compared`は並べ替えと
 * 印の対象か（比べる相手のいる候補）。 */
export interface RouteListEntry<T> {
  readonly route: T;
  readonly name: string;
  readonly compared: boolean;
}

/**
 * 「ルートの候補」の一覧の並びと名前。
 *
 * 生成した候補に届いた順で名前（`candidateName`）を振り、おすすめの順（並べた値`order`の小さい順）にしてから`sort`の順に並べ、
 * 編集で作ったルートを作った順に続ける。続きで足した候補も、前の候補と同じ値で比べた位置に入る。
 * 編集で作ったルートの名前は、たどった元の候補の名前に、その候補から作った順の番号を付ける（例: `A-1`）。
 * 値の同じ候補と値の無い候補は、おすすめの順のまま後ろへ置く。
 */
export function routeListEntries<T extends MeasuredRoute>(
  generated: readonly T[],
  edits: readonly { route: T; originId: string }[],
  sort: CandidateSort = "recommended",
  distanceGoalKm: number | null = null,
): RouteListEntry<T>[] {
  const named = generated
    .map((route, index) => ({ route, name: candidateName(index), compared: true }))
    .sort((a, b) => a.route.order.seconds - b.route.order.seconds);
  // ルートごとの、たどった元の候補の名前。編集は元より後ろに並ぶので、前から順に引ける。
  const roots = new Map(named.map(({ route, name }) => [route.id, name]));
  const edited = edits.map(({ route, originId }) => {
    const root = roots.get(originId) ?? "";
    const count = [...roots.values()].filter((name) => name === root).length;
    roots.set(route.id, root);
    return { route, name: `${root}-${count}`, compared: false };
  });
  return [...sortedCandidates(named, sort, distanceGoalKm), ...edited];
}
