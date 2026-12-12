"""地図のレンズの値の決まり（地図のレンズとルートの線が同じ決まりで出す）: 総合のレンズの id と、軸ごとの値から総合を出す決まりと、
値と段の境目の桁。

ルートの型（`domain/route.py`）も読むので、ほかの domain に依らない。
"""

from collections.abc import Mapping

import numpy as np
import numpy.typing as npt

#: 地図の総合のレンズ（軸ごとの代償の秒の和）のid。軸のidと同じ名前空間に並ぶので、軸には使えない。
TOTAL_LENS_ID = "total"
#: レンズの値（1kmあたりの代償の秒）を配る小数の桁。いちばん細かい段の幅（数秒/km）に対して色が変わらない桁にとどめ、タイルを小さくする。
LENS_VALUE_DECIMALS = 1


def round_lens_values(values: npt.ArrayLike) -> np.ndarray:
    """レンズの値と段の境目を`LENS_VALUE_DECIMALS`の桁へ丸める。どちらもこの1つの丸めに通す——丸めは大小を逆にしないので、
    丸める前に境目以上の値は丸めたあとも境目以上のまま（桁か丸め方が違うと、境目ちょうどの値が丸めで境目の下へ落ちうる）。"""
    return np.round(np.asarray(values, dtype=np.float64), LENS_VALUE_DECIMALS)


def lens_values_with_total[T: (float, np.ndarray)](per_axis: Mapping[str, T], zero: T) -> dict[str, T]:
    """軸ごとのレンズの値に、総合（`TOTAL_LENS_ID`。軸の和）を足した、レンズid→値（`zero`は和の始まり——配列なら同じ形の0）。"""
    return {TOTAL_LENS_ID: sum(per_axis.values(), zero), **per_axis}
