/** レンズ（地図を何で塗るか）の1つの値から、地図と`LensControl`へ渡すものを導く。
 *
 * 全道路の塗りもルート線の色分けも同じ`lens`から導き、レンズの種類ごとの分岐は持たない。
 */
import type { MapLens } from "@/lib/mapDisplay/mapLens";
import { NO_DATA_LEGEND_BAND, type MapColorLegendBand } from "@/lib/mapDisplay/mapColorLegend";
import { valueBands } from "@/lib/mapDisplay/valueScale";
import type { LegendEntry } from "@/lib/mapDisplay/legendFilter";
import { routeLens, type LensId } from "@/lib/mapDisplay/routeStyleModes";
import type { MapCatalog } from "@/features/map/mapCatalog";

/** レンズの凡例。地図がいま塗っているものの凡例だけを出す——塗っていない間に出すと、
 * 地図のどこにも無い色見本の表になる。ルート確定後はルート線を塗るレンズの凡例。 */
export function lensLegend(
  lens: LensId,
  hasDetail: boolean,
  catalog: Pick<MapCatalog, "lenses">,
): readonly LegendEntry[] {
  const painted = hasDetail
    ? routeLens(catalog.lenses, lens)
    : catalog.lenses.find((candidate) => candidate.lensId === lens);
  return painted === undefined ? [] : mapLensLegend(painted);
}

/** 地図上の色分け凡例。地図の線と同じ配色・しきい値から段階ラベル付きの凡例を組み立てる。
 * 末尾の「データなし」は値を受け取れなかった道路・区間の受け皿。 */
function mapLensLegend(lens: MapLens): MapColorLegendBand[] {
  const bands = valueBands(lens.display).map(({ key, label, color }) => ({ key, label, color }));
  return [...bands, NO_DATA_LEGEND_BAND];
}
