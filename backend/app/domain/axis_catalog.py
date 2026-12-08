"""画面が読む費用の軸の一覧（軸ごとの見せ方・レンズの段と、地図がその軸のレンズで道を塗る決まり）と、総合のレンズ。

呼び手が渡す1つの写し（`domain/model_settings.py: ModelSettings`）から組むので、軸の並び・段・塗る決まりが
同じ版の定義から出る。
"""

from app.domain.cost_axes import CostAxisCatalogEntry, LensBands, cost_axis_catalog
from app.domain.cost_preference import CostPreference
from app.domain.lens_equivalents import LENS_FACTS_PREFERENCE, lens_bands
from app.domain.lens_total import TOTAL_LENS_ID
from app.domain.lens_values import MapLens, lens_conditions, map_lens
from app.domain.model_settings import ModelSettings
from app.domain.strict_model import StrictModel


class CostAxisCatalogItem(CostAxisCatalogEntry):
    """費用の軸1本の見せ方と、地図がその軸のレンズ（`lens_id`は軸id）で道を塗る決まり。"""

    map_lens: MapLens


class TotalLens(StrictModel):
    """総合のレンズ（軸ごとの代償の秒の和）。軸ではないので倍率を持たない。"""

    lens_id: str
    label: str
    description: str
    icon_id: str
    lens: LensBands
    map_lens: MapLens


class CostAxisCatalogResponse(StrictModel):
    axes: list[CostAxisCatalogItem]
    total_lens: TotalLens
    # レンズの段の名前の事実を求めた利用者の値（全部の軸の倍率を書いた形）。利用者の値のつまみか軸の倍率がこれと違えば、その軸の
    # レンズは同じ事実の道を別の段の色で塗る。
    lens_facts_preference: CostPreference


def cost_axis_catalog_response(settings: ModelSettings) -> CostAxisCatalogResponse:
    """写しの定義の費用の軸の一覧と総合のレンズ。段は合成の道で走行の模型を解くので、イベントループの外で呼ぶ。"""
    definitions = settings.cost_axes
    conditions = lens_conditions(definitions)
    bands = lens_bands(settings)
    total = definitions.total_lens
    return CostAxisCatalogResponse(
        axes=[CostAxisCatalogItem(**entry.model_dump(), map_lens=map_lens(conditions[entry.axis_id], settings.tuning))
              for entry in cost_axis_catalog(definitions, bands)],
        total_lens=TotalLens(lens_id=TOTAL_LENS_ID, label=total.label, description=total.description,
                             icon_id=total.icon_id, lens=bands[TOTAL_LENS_ID],
                             map_lens=map_lens(conditions[TOTAL_LENS_ID], settings.tuning)),
        lens_facts_preference=LENS_FACTS_PREFERENCE.resolved(definitions),
    )
