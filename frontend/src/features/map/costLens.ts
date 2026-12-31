// 費用の軸の一覧（`GET /api/cost-axes`）から、地図のレンズ（総合と軸ごと。どれも1kmあたりの代償の秒で塗る）を導く。
// 一覧が届くまでは何も導かない。
import type { CostAxisCatalog, CostLensCatalog } from "@/hooks/useCostAxisCatalog";
import type { MapLens } from "@/lib/mapDisplay/mapLens";
import { costLensPaint } from "@/lib/mapDisplay/costLensPaint";
import type { MapTheme } from "@/lib/mapTheme";
import type { LensOption } from "@/features/map/LensControl/LensRow";

type LensPresentation = CostLensCatalog["totalLens"];

function mapLens(presentation: LensPresentation, ground: MapTheme): MapLens {
  return {
    lensId: presentation.axisId,
    label: presentation.label,
    description: presentation.description,
    iconId: presentation.iconId,
    materialConditions: presentation.mapLens.material_conditions,
    display: costLensPaint(presentation, ground),
    formula: presentation.mapLens.formula,
  };
}

/** 地図が塗るレンズ（総合を先に、続けて軸の順）。費用の軸の一覧が届くまでは空。 */
export function costLenses(catalog: CostAxisCatalog, ground: MapTheme): MapLens[] {
  const { lenses } = catalog;
  if (lenses === null) return [];
  return [lenses.totalLens, ...catalog.axes].map((presentation) => mapLens(presentation, ground));
}

/** レンズの選択肢（総合を先に、続けて軸の順。数えない軸のレンズは、選べるレンズの一覧`lenses`に無い）。 */
export function costLensOptions(lenses: readonly MapLens[]): LensOption[] {
  return lenses.map((lens) => ({
    id: lens.lensId,
    label: lens.label,
    description: lens.description,
    iconId: lens.iconId,
  }));
}
