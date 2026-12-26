"""`batch/source_adapters/npa_honhyo.py`——警察庁の本票の緯度・経度の列（度分秒を連結した数字列）を10進の度へ読む。

入口は`latitude_from_raw`・`longitude_from_raw`。読めない列と、日本の範囲を外れた値はNoneになる。
度分秒の読み方（どちらも同じ変換を通る）は、配布物の実データ1行（緯度と経度）も表の行に置いて見る。

ここで見ないもの:
- 本票CSVを読んで範囲の中の行を返す取込（`read_npa_honhyo`）→ どのテストも通さない（派生の段のテストは
  `tests/source_ingest.py`でアダプタを差し替えて入れる）
- 生データの列から判定するSQL（自転車の関与・死亡・発生年）と帰属の半径・重み → 実行して数える
  `test_derive_counts.py`・`test_point_tiles.py`
- 本票CSVの取得と保存 → `test_fetch_cli.py`
"""

import pytest

from app.batch.source_adapters.npa_honhyo import latitude_from_raw, longitude_from_raw


def encode(degrees: int, minutes: int, milliseconds: int) -> str:
    """本票の表記: 右5桁が秒×1000、次の2桁が分、残りが度（警察庁のコード表の定義）。"""
    return f"{degrees}{minutes:02d}{milliseconds:05d}"


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("35.40105", None),  # 数字以外を含む
        ("1234567", None),  # 度の桁が無い
        (encode(35, 59, 59999), pytest.approx(35 + 59 / 60 + 59.999 / 3600)),  # 分も秒も60未満
        (encode(35, 60, 0), None),  # 分が60
        (encode(35, 0, 60000), None),  # 秒が60
        (encode(20, 0, 0), 20.0),  # 日本の範囲の端は含む
        (encode(46, 0, 0), 46.0),
        (encode(19, 59, 59999), None),
        (encode(46, 0, 1), None),
        # 本票CSVの実データ1行目（北海道札幌方面）。桁の切り出しの取り違えは、合成した値では気づきにくい——秒が3桁ぶん
        # スケールされている点を含め、配布物そのもので確かめる。
        ("431007628", pytest.approx(43 + 10 / 60 + 7.628 / 3600, abs=1e-4)),
    ],
)
def test_a_latitude_is_read_from_the_notation_within_japan(raw, expected):
    assert latitude_from_raw(raw) == expected


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("35.40105", None),
        ("1234567", None),
        (encode(122, 0, 0), 122.0),
        (encode(154, 0, 0), 154.0),
        (encode(121, 59, 59999), None),
        (encode(154, 0, 1), None),
        ("1410328320", pytest.approx(141 + 3 / 60 + 28.320 / 3600, abs=1e-4)),  # 本票CSVの実データ1行目
    ],
)
def test_a_longitude_is_read_from_the_notation_within_japan(raw, expected):
    assert longitude_from_raw(raw) == expected
