"""ルートの区間に載せる道の区分（分け方ごとの区分と「公園・水辺」）を、切り出した道路網の行から読む。

鍵は分け方（地図の道の線の層のid）と、土地被覆のクラスの並びを載せると宣言した層のid（`domain/map_display.py: segment_series_layer`）。
呼び名と色は、受け取る側が画面の設定の区分と土地被覆のクラスから引く。
- 分け方の値は地図の線の層の値（`domain/road_classes.py: layer_columns`）。
- 「公園・水辺」は、割合が最も多いクラスの割合の材料のid（`domain/landcover.py: LandcoverClass.percent_field`）。
  同率は`domain/landcover.py: LANDCOVER_CLASSES`の並びで先のクラスを取る。
"""

import math
from dataclasses import dataclass

from app.domain.attributes import CategoricalColumn
from app.domain.landcover import LANDCOVER_CLASSES
from app.domain.map_display import segment_series_layer
from app.domain.road_network import RoadSlice
from app.domain.timed_regulations import RegulationJudgement

_LANDCOVER_LAYER = segment_series_layer("landcoverClass")


@dataclass(frozen=True)
class SegmentClassReader:
    """切り出した道路網の区間から、分け方・「公園・水辺」→区分を読む。列は切り出しごとに1度だけ引く。"""

    road: RoadSlice
    classes: tuple[tuple[str, CategoricalColumn], ...]
    landcover_columns: tuple[tuple[str, int], ...]

    @classmethod
    def of(cls, road: RoadSlice) -> "SegmentClassReader":
        network = road.network
        return cls(
            road=road,
            classes=tuple(road.layers.items()),
            landcover_columns=tuple(
                (c.percent_field, network.numeric_ids.index(c.percent_field)) for c in LANDCOVER_CLASSES
            ),
        )

    def values_at(self, index: int, judgement: RegulationJudgement | None) -> dict[str, str | None]:
        """切り出しの中の`index`番目の区間の、分け方・「公園・水辺」→区分。分け方の値は、区間を通ったレグの交通規制の判定
        `judgement`があればその値（時刻で変わる規制の区分を、ルートが避けた時間帯で出す）。"""
        row = int(self.road.rows[index])
        values: dict[str, str | None] = {key: column.value_at(row) for key, column in self.classes}
        if judgement is not None and (judged := judgement.layer_values_at(index)) is not None:
            values.update(judged)
        values[_LANDCOVER_LAYER] = self._dominant_landcover(row)
        return values

    def _dominant_landcover(self, row: int) -> str | None:
        dominant, largest = None, -math.inf
        for percent_field, column in self.landcover_columns:
            share = float(self.road.network.numeric_values[row, column])
            if not math.isnan(share) and share > largest:
                dominant, largest = percent_field, share
        return dominant
