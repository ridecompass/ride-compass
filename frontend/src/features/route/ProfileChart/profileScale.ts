import { useMemo } from "react";

import { roundToDigits } from "@/lib/numberFormat";
import { kmOfPickedPoint, routeStretches, type RouteStretch } from "@/lib/routeDistance";
import type { RouteSegmentDetail, SelectedRouteSegment } from "@/types/route";

/** 描画の座標。横は距離を`PROFILE_VIEW_WIDTH`へ、縦は`PROFILE_VIEW_HEIGHT`の中へ描き、枠いっぱいへ伸ばす。 */
export const PROFILE_VIEW_WIDTH = 1000;
export const PROFILE_VIEW_HEIGHT = 100;

/** 標高の図の高さ。結果の詳細・走行中の地図の下・ルート編集のどこでも、地図と候補を広く残すよう低くする。 */
export const ELEVATION_HEIGHT = "4.5rem";

/** 値を描画の縦座標へ置く関数。`range`の最大を`top`、最小を`bottom`に置き、幅が無ければ真ん中に置く。 */
export const heightScale =
  (range: { readonly min: number; readonly max: number } | null, top: number, bottom: number) => (value: number) =>
    range === null || range.max <= range.min
      ? (top + bottom) / 2
      : bottom - ((value - range.min) / (range.max - range.min)) * (bottom - top);

/** 線の点`points`（svg の座標の文字）の下から、縦座標`bottom`までの面の点。 */
export function areaUnder(points: readonly string[], bottom: number): string {
  const xOf = (point: string) => point.split(",")[0];
  return `${xOf(points[0])},${bottom} ${points.join(" ")} ${xOf(points[points.length - 1])},${bottom}`;
}

/** 図の目盛りと図の下の文字の大きさ。走行中は走りながら読めるよう、結果の図より大きくする。 */
export function profileTextClass(riding: boolean): string {
  return riding ? "text-body" : "text-caption";
}

/** 図の幅に広げて見せる距離の範囲。 */
export type ProfileView = { readonly startKm: number; readonly endKm: number };

/** 広げて見せる範囲の最も短い長さ（km）。区間（約500m）が図の幅の半分より細くならない。 */
export const MIN_VIEW_KM = 1;

/** 長さ`spanKm`の範囲を、距離`anchorKm`が範囲の左から`anchorRatio`（0〜1）の所に来るよう置く。長さは`MIN_VIEW_KM`から横軸の長さ
 * `widthKm`までに、範囲は横軸の中に寄せる。横軸の全体になるならnull（広げていない）。 */
export function viewAround(anchorKm: number, anchorRatio: number, spanKm: number, widthKm: number): ProfileView | null {
  const span = Math.max(Math.min(MIN_VIEW_KM, widthKm), spanKm);
  if (span >= widthKm) return null;
  const startKm = Math.min(widthKm - span, Math.max(0, anchorKm - anchorRatio * span));
  return { startKm, endKm: startKm + span };
}

export type ProfileScale = {
  readonly columns: readonly RouteStretch<RouteSegmentDetail>[];
  /** ルートの長さ。 */
  readonly routeKm: number;
  /** 横軸の右端の距離。 */
  readonly widthKm: number;
  /** 図の幅に見せている範囲（広げていなければ横軸の全体）。 */
  readonly view: ProfileView;
  /** 距離を描画の横座標へ（見せている範囲の外は0〜`PROFILE_VIEW_WIDTH`の外になる）。 */
  readonly xOf: (km: number) => number;
};

/** 区間の並びと横軸。横軸の右端は`scaleKm`とルートの長さの長い方で、`view`があればその範囲を図の幅に広げる。 */
export function useProfileScale(
  segments: readonly RouteSegmentDetail[],
  scaleKm: number,
  view: ProfileView | null,
): ProfileScale {
  const columns = useMemo(() => routeStretches(segments), [segments]);
  const routeKm = columns.length === 0 ? 0 : columns[columns.length - 1].endKm;
  const widthKm = Math.max(scaleKm, routeKm);
  const shown =
    (view === null ? null : viewAround(view.startKm, 0, view.endKm - view.startKm, widthKm)) ??
    ({ startKm: 0, endKm: widthKm } as const);
  const { startKm, endKm } = shown;
  return useMemo(
    () => ({
      columns,
      routeKm,
      widthKm,
      view: { startKm, endKm },
      xOf: (km: number) =>
        endKm > startKm ? roundToDigits(((km - startKm) / (endKm - startKm)) * PROFILE_VIEW_WIDTH, 2) : 0,
    }),
    [columns, routeKm, widthKm, startKm, endKm],
  );
}

/** 選んだ地点が入っている柱と、選んだ地点をその区間の道なりの形に当てたルートの上の距離。選んでいない・柱が無ければnull。 */
export function selectedPoint(
  columns: readonly RouteStretch<RouteSegmentDetail>[],
  selected: SelectedRouteSegment | null,
): { column: RouteStretch<RouteSegmentDetail>; km: number } | null {
  const column = selected === null ? undefined : columns.find((stretch) => stretch.segment === selected.segment);
  return selected === null || column === undefined ? null : { column, km: kmOfPickedPoint(column, selected) };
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
