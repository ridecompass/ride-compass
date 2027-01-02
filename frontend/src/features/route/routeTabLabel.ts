import type { RouteCandidate } from "@/types/route";

// 候補の一覧の並び・群・名前を組み立てる純関数。
//
// 生成した候補の名前（A・B…）は届いた順に振り、続きの候補が間に入っても名前は変えない。

/** 届いた順で`index`番目（0から）の候補の名前。A〜Zの次はAA・AB…と表計算の列の名前のように数え、地図の札とカードに入る短さにする。 */
export function candidateName(index: number): string {
  const letter = String.fromCharCode("A".charCodeAt(0) + (index % 26));
  return index < 26 ? letter : candidateName(Math.floor(index / 26) - 1) + letter;
}

/** 一覧の1行。`name`はそのルートを指す名前（カードと地図の札に出し、編集で作ったルートの元との差にも使う）、`compared`は言葉の
 * 札の対象か（比べる相手のいる候補）。 */
export interface RouteListEntry<T> {
  readonly route: T;
  readonly name: string;
  readonly compared: boolean;
}

/**
 * 「ルートの候補」の一覧の並びと名前。
 *
 * 生成した候補に届いた順で名前（`candidateName`）を振り、おすすめの順（並べた値`order`の小さい順。値の同じ候補は届いた順）に並べ、
 * 編集で作ったルートを作った順に続ける。続きで足した候補も、前の候補と同じ値で比べた位置に入る。
 * 編集で作ったルートの名前は、たどった元の候補の名前に、その候補から作った順の番号を付ける（例: `A-1`）。
 */
export function routeListEntries<T extends Pick<RouteCandidate, "id" | "order">>(
  generated: readonly T[],
  edits: readonly { route: T; originId: string }[],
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
  return [...named, ...edited];
}
