import { useMemo } from "react";

import { roundToDigits } from "@/lib/numberFormat";
import { routeStretches, type RouteStretch } from "@/lib/routeDistance";
import type { RouteSegmentDetail } from "@/types/route";

/** 描画の座標。横は距離を`PROFILE_VIEW_WIDTH`へ、縦は`PROFILE_VIEW_HEIGHT`の中へ描き、枠いっぱいへ伸ばす。 */
export const PROFILE_VIEW_WIDTH = 1000;
export const PROFILE_VIEW_HEIGHT = 100;

/** 図の目盛りと図の下の文字の大きさ。走行中は走りながら読めるよう、結果の図より大きくする。 */
export function profileTextClass(riding: boolean): string {
  return riding ? "text-body" : "text-caption";
}

export type ProfileScale = {
  readonly columns: readonly RouteStretch<RouteSegmentDetail>[];
  /** ルートの長さ。 */
  readonly routeKm: number;
  /** 横軸の右端の距離。 */
  readonly widthKm: number;
  /** 距離を描画の横座標へ。 */
  readonly xOf: (km: number) => number;
};

/** 区間の並びと横軸。横軸の右端は`scaleKm`とルートの長さの長い方。 */
export function useProfileScale(segments: readonly RouteSegmentDetail[], scaleKm: number): ProfileScale {
  const columns = useMemo(() => routeStretches(segments), [segments]);
  const routeKm = columns.length === 0 ? 0 : columns[columns.length - 1].endKm;
  const widthKm = Math.max(scaleKm, routeKm);
  return useMemo(
    () => ({
      columns,
      routeKm,
      widthKm,
      xOf: (km: number) => (widthKm > 0 ? roundToDigits((km / widthKm) * PROFILE_VIEW_WIDTH, 2) : 0),
    }),
    [columns, routeKm, widthKm],
  );
}

/** 距離`km`が入っている柱と、その柱の中の割合（0〜1）。範囲の外は端の柱へ寄せる。長さのある柱が無ければnull。 */
export function columnAtKm<S extends { readonly startKm: number; readonly endKm: number }>(
  columns: readonly S[],
  km: number,
): { column: S; fraction: number } | null {
  const usable = columns.filter((column) => column.endKm > column.startKm);
  if (usable.length === 0) return null;
  let low = 0;
  let high = usable.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (km < usable[mid].endKm) high = mid;
    else low = mid + 1;
  }
  const column = usable[low];
  const fraction = (km - column.startKm) / (column.endKm - column.startKm);
  return { column, fraction: Math.min(1, Math.max(0, fraction)) };
}
