// 現在地を、ルートの上のどこ（始点からの距離）と見るか。
//
// 最も近い点を取るが、往復のように同じ道を2度通るルートでは、行きと帰りのどちらの点もほぼ同じ近さになる。そこで
// 最も近い点と余裕の内で並ぶ点のうち、前の位置から続くものを選ぶ。折り返しの近くでは行きと帰りの点が前の位置から
// 同じだけ離れるので、後ろへ戻る側の隔たりを重く数えて、前へ進んだ側を取る。前の位置からだけ選ぶと、一度行きの側に
// 乗った帰りの点は行きの側で前へ進む点として選ばれ続けるので、進む向きが分かれば、向きの合わない側を先に外す。

import { turnBetween } from "@/lib/cardinalLabel";
import type { EdgeProjection, TrackProjection } from "@/lib/routeDistance";

/**
 * ルートの線（道の中心）と、その道を走る現在地の隔たりとして見込む幅（m）。最も近い点からの隔たりの差がこれより小さい点は、
 * 同じ近さとして前の位置から続く側を選び、位置の誤差よりこれだけ遠く離れるまではルートを外れたとしない。端末の位置の誤差と、
 * 往復で上下線を分けて走る道の行きと帰りの間隔・広い道の中心から端までより大きくする。大きくするほど、別の所を通る点まで
 * 続く側の候補に残り、ルートを外れて別の所へ移ったときに最も近い点へ移るのも、外れたと出すのも遅れる。
 */
export const ROUTE_MATCH_SLACK_M = 30;

// 隣の辺との隔たりの差がこれより小さければ同じ近さと見る（m）。往復の折り返しでは行きと帰りの辺が隣り合い、同じ形でも
// 計算の端数だけ隔たりが違うので、差を見ずに比べると片側が谷から落ちる。
const SAME_OFFSET_M = 0.01;

// 前の位置から後ろへ戻る点の隔たりを、前へ進む点の何倍に数えるか。1より大きければよい。
const BACKWARD_WEIGHT = 2;

// 辺の向きと進む向きの差がこれを超える辺は、進む向きに合わないとして外す（度）。90度だと、折り返し・つづら折りの角で
// 向きが変わり始めた辺まで外し、同じ向きの先の段へ飛ぶ。
const HEADING_MISMATCH_DEG = 120;

/**
 * 現在地の、ルートの上の距離（km）。`projected`は現在地をルートの辺へ射影したもの（`projectOnTrack`）。`previousKm`は
 * 前に見た位置で、無ければ始点に近い側を選ぶ。`headingDeg`は位置が持つ進む向き（真北0・時計回りの度）で、無ければnull。
 * 向きがあれば、辺の向きが合う側から選び、どの側も合わなければ向きを見ずに選ぶ。ルートの形が無ければnull。
 */
export function locateOnRoute(
  projected: readonly EdgeProjection[],
  previousKm: number | null,
  headingDeg: number | null,
): number | null {
  if (projected.length === 0) return null;
  const nearest = Math.min(...projected.map(({ offsetM }) => offsetM));
  // ルートに沿って近づいて離れる谷（前後の辺より近い辺）のうち、最も近い点と余裕の内で並ぶもの。
  const candidates = projected.filter(({ offsetM }, i) => {
    if (offsetM > nearest + ROUTE_MATCH_SLACK_M) return false;
    const neighbors = [projected[i - 1], projected[i + 1]];
    return !neighbors.some((neighbor) => neighbor !== undefined && offsetM > neighbor.offsetM + SAME_OFFSET_M);
  });
  const aligned =
    headingDeg === null
      ? []
      : candidates.filter(
          ({ bearing }) => bearing !== null && turnBetween(bearing, headingDeg) <= HEADING_MISMATCH_DEG,
        );
  const reference = previousKm ?? 0;
  const cost = (km: number) => (km >= reference ? km - reference : (reference - km) * BACKWARD_WEIGHT);
  let best: number | null = null;
  for (const { km } of aligned.length > 0 ? aligned : candidates) {
    if (best === null || cost(km) < cost(best)) best = km;
  }
  return best;
}

/**
 * 現在地が、ルートから外れているか。`projected`は現在地をルートの辺へ射影したもの（`projectOnTrack`）。端末が位置と一緒に
 * 返す誤差`accuracyM`（m）に`ROUTE_MATCH_SLACK_M`を足した幅を超えてルートから離れていれば外れている。誤差だけを
 * 境目にすると、線は道の中心を通るので、広い道の端を走るだけで外れたと出る。誤差が分からなければ、
 * 外れていないとみなす。
 */
export function offRoute(projected: readonly TrackProjection[], accuracyM: number | null): boolean {
  if (accuracyM === null || projected.length === 0) return false;
  return Math.min(...projected.map(({ offsetM }) => offsetM)) > accuracyM + ROUTE_MATCH_SLACK_M;
}
