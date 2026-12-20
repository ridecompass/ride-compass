import { translate } from "@/i18n/config";

// 候補の一覧の並び・群・名前を組み立てる純関数。
//
// 生成した候補はbackendが返したおすすめの順のまま置き、ここで並べ替えない。

/** 一覧の群。並びは生成した候補 → 合成で、群が変わる所に区切りの線を引く。 */
export type RouteListGroup = "generated" | "spliced";

/** 一覧の1行。`name`はそのルートを指す名前（カードと地図の札に出し、「元のルートとの違い」の元の名前にも使う）。 */
interface RouteListEntry<T> {
  route: T;
  group: RouteListGroup;
  name: string;
}

/**
 * 「ルートの候補」の一覧の並びと名前。
 *
 * 生成した候補におすすめの順で1から「候補N」と番号を振り、合成で作ったルートを作った順に「組み合わせN」で続ける。番号がおすすめの順位になる。
 */
export function routeListEntries<T>(
  generated: readonly T[],
  edits: readonly { route: T; number: number }[],
): RouteListEntry<T>[] {
  const numbered = generated.map((route, index) => ({
    route,
    group: "generated" as const,
    name: translate("route.tabLabel.generated", { number: String(index + 1) }),
  }));
  const spliced = edits.map(({ route, number }) => ({
    route,
    group: "spliced" as const,
    name: translate("route.tabLabel.spliced", { number: String(number) }),
  }));
  return [...numbered, ...spliced];
}
