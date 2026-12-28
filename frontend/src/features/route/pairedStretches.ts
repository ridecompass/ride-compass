/**
 * 2本のルートの道を、通る順に対応づける。経路の同一性の判定だけを行い、軸の計算式は持たない
 * （docs/architecture/design-principles.md 構造仕様1）。
 */
import { routeEdgeKms } from "@/lib/routeDistance";
import type { RouteCandidate } from "@/types/route";

/** 道の並び。`at`は道の境ごとの、始まりからの道のり（km）で、`keys`より1つ多い。 */
export interface Track {
  readonly keys: readonly string[];
  readonly at: readonly number[];
}

/** 2つの並びに同じ順で現れる道の組（長さの和が一番大きいもの）。 */
export function sharedRoads(a: Track, b: Track): [number, number][] {
  const width = b.keys.length + 1;
  const best = new Float64Array((a.keys.length + 1) * width);
  const paired = (i: number, j: number) =>
    a.keys[i] === b.keys[j] ? best[(i + 1) * width + j + 1] + a.at[i + 1] - a.at[i] : -1;
  for (let i = a.keys.length - 1; i >= 0; i--)
    for (let j = b.keys.length - 1; j >= 0; j--)
      best[i * width + j] = Math.max(best[(i + 1) * width + j], best[i * width + j + 1], paired(i, j));
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < a.keys.length && j < b.keys.length;) {
    const here = best[i * width + j];
    // 組にできるなら先に組にする（長さ0の道も、同じ道として数える）。
    if (paired(i, j) === here) pairs.push([i++, j++]);
    else if (best[(i + 1) * width + j] === here) i++;
    else j++;
  }
  return pairs;
}

/** `edge_ids`における区間`[start, end)`。 */
export interface RouteStretch {
  readonly start: number;
  readonly end: number;
}

/** 元のルートの区間と、それに対応する相手側の区間の組。寄り道を足した・外しただけの所は、片側が空になる。 */
export interface PairedStretch {
  readonly displayed: RouteStretch;
  readonly target: RouteStretch;
}

/** 変更した区間どうしの間がこれより短ければ、続いた1つの変更と数える（km）。 */
const JOIN_KM = 0.1;

/** 元の`base`と変更後の`current`が別々の道を通る区間を、起点に近い順に、利用者が1か所と数える単位にまとめて返す。 */
export function changedStretches(base: RouteCandidate, current: RouteCandidate): PairedStretch[] {
  const [a, b] = [base, current].map((route): Track => ({ keys: route.edge_ids, at: routeEdgeKms(route) }));
  const changed: PairedStretch[] = [];
  let [i, j] = [0, 0];
  for (const [p, q] of [...sharedRoads(a, b), [a.keys.length, b.keys.length]]) {
    if (p > i || q > j) {
      const last = changed.at(-1);
      const joins = last !== undefined && b.at[j] - b.at[last.target.end] < JOIN_KM;
      const from = joins ? { base: last.displayed.start, current: last.target.start } : { base: i, current: j };
      if (joins) changed.pop();
      changed.push({ displayed: { start: from.base, end: p }, target: { start: from.current, end: q } });
    }
    [i, j] = [p + 1, q + 1];
  }
  return changed;
}
