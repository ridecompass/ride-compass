// 費用のレンズ（総合と費用の軸ごと。どれも1kmあたりの代償の秒）の段の塗り。地図の道・ルートの線・候補の帯が同じ段にする。
import type { MapTheme } from "@/lib/mapTheme";
import { NO_DATA_LEGEND_BAND } from "@/lib/mapDisplay/mapColorLegend";
import { bandAt, valueBands, type MapPaintDeclaration } from "@/lib/mapDisplay/valueScale";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";

/** レンズの値の単位。段の境目も凡例の範囲もこの単位で書く。 */
export const LENS_SECONDS_UNIT = routeGenerateConfig.lens_unit;
/** レンズの量の名前。レンズを述べる画面の文が差し込む。 */
export const LENS_QUANTITY_LABEL = routeGenerateConfig.lens_quantity_label;

/** 塗りを決めるレンズの見せ方（`GET /api/cost-axes`の総合のレンズと軸の行が持つ段）。 */
export interface CostLensBands {
  readonly lens: { readonly thresholds: readonly number[] };
}

/** レンズの段の塗り。 */
export function costLensPaint(presentation: CostLensBands, ground: MapTheme): MapPaintDeclaration {
  return { ground, boundaries: presentation.lens.thresholds, unit: LENS_SECONDS_UNIT };
}

/** レンズの区間の値（1kmあたりの代償の秒）を、地図のルートの線と同じ段の色にする関数。値が無ければ値なしの色。段の表は1度作り、値ごとに引く。 */
export function costLensColorOf(
  presentation: CostLensBands,
  ground: MapTheme,
): (value: number | null | undefined) => string {
  const bands = valueBands(costLensPaint(presentation, ground));
  return (value) => (value == null ? NO_DATA_LEGEND_BAND.color : bandAt(bands, value).color);
}
