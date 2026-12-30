"""`domain/attributions.py`——出典の文のうち、Overture の地点の出典を出どころから組む`overture_places_attribution`。

出どころの表は架空の行を渡す（本番の表の文そのものは見ない。書き写しになる）。
"""

from app.domain.attributions import OverturePlaceSource, overture_places_attribution


def test_the_overture_attribution_names_every_source_beside_its_own_license():
    """出どころの名前がライセンスと違う括弧に並ぶと、別のライセンスのデータとして表示してしまう。"""
    sources = [OverturePlaceSource("A", "L1"), OverturePlaceSource("B", "L2", before_license="c ", after_license=" n"),
               OverturePlaceSource("C", "L1")]

    assert overture_places_attribution(sources).endswith("Data from A, C (L1), B (c L2 n)")
