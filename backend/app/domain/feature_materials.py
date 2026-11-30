"""地図のフィーチャー（路面タイルの`feature_key`の単位）ごとの材料（地図の道の線の層が区分を塗る入力）。"""

from collections.abc import Iterator
from dataclasses import dataclass

import numpy as np

from app.domain.attributes import CategoricalColumn, MaterialColumn
from app.domain.material_catalog import MATERIAL_CATALOG, MaterialSpec


@dataclass(frozen=True)
class FeatureMaterials:
    """フィーチャーごとの材料。`columns`の各列は`feature_keys`と同じ並び（数値・真偽はfloatの配列で欠損は
    NaN、分類は`CategoricalColumn`）。"""

    feature_keys: tuple[str, ...]
    columns: dict[str, MaterialColumn]

    def __len__(self) -> int:
        return len(self.feature_keys)

    def _tile_materials(self) -> Iterator[tuple[str, MaterialSpec, MaterialColumn]]:
        """タイルの名前（`MaterialSpec.tile_property`）を持つ材料の、その名前と宣言と列。"""
        for material_id, spec in MATERIAL_CATALOG.items():
            if spec.tile_property is not None and material_id in self.columns:
                yield spec.tile_property, spec, self.columns[material_id]

    def tile_values(self) -> np.ndarray:
        """`tile_properties`が出す材料の、フィーチャーごとの値の行（`(フィーチャー, 材料)`。分類は語彙の番号、値なしはNaN）。"""
        return np.column_stack([np.zeros((len(self), 0)), *(
            column.codes if isinstance(column, CategoricalColumn) else column for *_, column in self._tile_materials())])

    def tile_properties(self, row: int) -> dict[str, str | float | bool]:
        """`row`番目のフィーチャーの、タイルの名前（`MaterialSpec.tile_property`）で出す材料。真偽は該当だけを`true`で
        出し、値の無い材料と非該当の真偽は出さない（小窓は無いことを値の無いこととして読む）。"""
        properties: dict[str, str | float | bool] = {}
        for name, spec, column in self._tile_materials():
            if isinstance(column, CategoricalColumn):
                if (text := column.value_at(row)) is not None:
                    properties[name] = text
                continue
            value = float(column[row])
            if np.isnan(value):
                continue
            if spec.dtype == "boolean":
                if value:
                    properties[name] = True
                continue
            properties[name] = value
        return properties
