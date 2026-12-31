// ルートの線の色分けのモード（レンズ）。値はルートを作ったときに計算済みの区間（segments）が持ち、切り替えは
// MapLibreの色の式を差し替えるだけ。モードは地図のレンズ（`lib/mapDisplay/mapLens.ts: MapLens`）から導く。

import palette from "@/types/generated/palette.json";
import type { MapLens } from "./mapLens";
import { NO_DATA_LEGEND_BAND } from "./mapColorLegend";
import { bandStep, valueBands } from "./valueScale";

/** レンズ（地図を何で塗るか）の識別子。`UNSELECTED_LENS_ID`（レンズを選んでいない。ルート後はルート線を総合のレンズで塗る）
 * 以外は費用のレンズのid（総合か費用の軸）。ルート前は全道路、ルート後はルート線を同じ識別子で塗る。 */
export type LensId = "unselected" | (string & {});
/** レンズの中立色。レンズを選んでいないときの印に使う（候補線の非選択色と同じ）。 */
export const LENS_NEUTRAL_COLOR = palette.semantic.neutral;

export const UNSELECTED_LENS_ID: LensId = "unselected";

export interface RouteStyleMode {
  /** MapLibreのline-colorに渡すスタイル式 */
  colorExpression: unknown[];
  /** 値が無い区間で真になる式（区間の線を破線にする）。値を読まずに1色で塗るモードは持たない。 */
  noDataExpression?: unknown[];
}

/** ルートの線を塗るレンズ。選んでいないときは先頭（総合）のレンズ。 */
export function routeLens(lenses: readonly MapLens[], id: LensId): MapLens | undefined {
  return id === UNSELECTED_LENS_ID ? lenses[0] : lenses.find((lens) => lens.lensId === id);
}

// 区間の、そのレンズの1kmあたりの代償の秒を、地図の道と同じ段（`valueScale.ts: valueBands`）で塗る。区間の値にはnullが
// 明示的に入り、to-numberはnullを0にするため、null（データなし）を先に分ける。
export function lensRouteStyleMode(lens: Pick<MapLens, "lensId" | "display">): RouteStyleMode {
  const valueExpression: unknown[] = ["get", lens.lensId, ["get", ROUTE_LENS_SECONDS_PROPERTY]];
  const bands = valueBands(lens.display);
  const value: unknown[] = ["to-number", valueExpression];
  const noData: unknown[] = ["==", valueExpression, null];
  const colorExpression: unknown[] = [
    "case",
    noData,
    NO_DATA_LEGEND_BAND.color,
    bandStep(bands, value, (band) => band.color),
  ];
  return { colorExpression, noDataExpression: noData };
}

/** ルートの区間の地物の、レンズid（総合と費用の軸）→1kmあたりの代償の秒を持つプロパティ（応答の区間の
 * `lens_seconds_per_km`をそのまま載せる。地図のレンズと同じ物差しの量）。 */
export const ROUTE_LENS_SECONDS_PROPERTY = "lens_seconds_per_km";
