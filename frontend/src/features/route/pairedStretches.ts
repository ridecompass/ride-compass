/**
 * 2本のルートが別々の道を通る区間を、Edge id列（`RouteCandidate.edge_ids`）の差から対応づける。経路の同一性の判定だけを行い、
 * 軸の計算式は持たない（docs/architecture/design-principles.md 構造仕様1）。
 */
import { routeEdgeKms } from "@/lib/routeDistance";
import type { RouteCandidate } from "@/types/route";

/** `edge_ids`における区間`[start, end)`。 */
interface RouteStretch {
  start: number;
  end: number;
}

/** 元のルートの区間と、それに対応する相手側の区間の組。 */
export interface PairedStretch {
  displayed: RouteStretch;
  target: RouteStretch;
}

/** `displayed`のうち`target`が通らないEdgeの連続した区間を、起点に近い順に返す。 */
function differingStretches(displayed: readonly string[], target: readonly string[]): RouteStretch[] {
  const onTarget = new Set(target);
  const stretches: RouteStretch[] = [];
  let start: number | null = null;
  displayed.forEach((edgeId, index) => {
    if (!onTarget.has(edgeId)) {
      if (start === null) start = index;
    } else if (start !== null) {
      stretches.push({ start, end: index });
      start = null;
    }
  });
  if (start !== null) stretches.push({ start, end: displayed.length });
  return stretches;
}

/**
 * 2本が別々の道を通る区間を、元の側と相手側で対応づけて返す。
 *
 * 元のルートが共有ノードXで分かれてYで戻るなら、相手もXからYまでを別の道で進む——その間の相手のEdgeは定義上どれも元のルートに
 * 無いため、区間は同じ本数・同じ順で現れる。本数が食い違ったら対応づけを諦めてnullを返す（片側だけの区間を組にすると、
 * 実際に変わる所と食い違う）。
 */
export function pairedStretches(displayed: readonly string[], target: readonly string[]): PairedStretch[] | null {
  const displayedStretches = differingStretches(displayed, target);
  const targetStretches = differingStretches(target, displayed);
  if (displayedStretches.length !== targetStretches.length) return null;
  return displayedStretches.map((stretch, index) => ({ displayed: stretch, target: targetStretches[index] }));
}

/** 変わり始めから変わり終わりまでの1つの区間。 */
function outerStretch(base: readonly string[], current: readonly string[]): PairedStretch {
  const shorter = Math.min(base.length, current.length);
  let head = 0;
  while (head < shorter && base[head] === current[head]) head += 1;
  let tail = 0;
  while (tail < shorter - head && base[base.length - 1 - tail] === current[current.length - 1 - tail]) tail += 1;
  return {
    displayed: { start: head, end: base.length - tail },
    target: { start: head, end: current.length - tail },
  };
}

/** 変更した区間どうしの間がこれより短ければ、続いた1つの変更と数える（km）。 */
const JOIN_KM = 0.1;

/** 元の`base`と変更後の`current`が別々の道を通る区間を、利用者が1か所と数える単位にまとめる。区間ごとに対応づけられない変更（寄り道を
 * 足しただけのとき等）は、変わり始めから変わり終わりまでの1か所にする。 */
export function changedStretches(base: RouteCandidate, current: RouteCandidate): PairedStretch[] {
  const kms = routeEdgeKms(current);
  const pairs = pairedStretches(base.edge_ids, current.edge_ids) ?? [outerStretch(base.edge_ids, current.edge_ids)];
  return pairs.reduce<PairedStretch[]>((joined, next) => {
    const last = joined.at(-1);
    if (last === undefined || kms[next.target.start] - kms[last.target.end] >= JOIN_KM) return [...joined, next];
    return [
      ...joined.slice(0, -1),
      {
        displayed: { start: last.displayed.start, end: next.displayed.end },
        target: { start: last.target.start, end: next.target.end },
      },
    ];
  }, []);
}
