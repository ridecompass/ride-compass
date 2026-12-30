"""`domain/flood_forecast.py`——指定河川洪水予報の電文1件から、出発地点にかかる発表中の予報を取り出す。

入口は`extract_active_flood_forecast`。

ここで見ないもの:
- 電文の形を`FloodBulletin`へ解くこと・コードを段へ読み替えること → `test_flood_client.py`
- 地点から区域を引くこと・電文を集めて並べること → `test_flood_service.py`
- 段階ごとの呼び名`FLOOD_LEVEL_LABELS`——段の宣言から導き、全段がそろっていることは
  `domain/warning_display.py`がimportの時点で全段を引いて確かめる
"""

import pytest

from app.domain.flood_forecast import FloodBulletin, extract_active_flood_forecast
from app.domain.warning_levels import WarningBadgeLevel

ACTIVE: WarningBadgeLevel = "severe_warning"


def _bulletin(level: WarningBadgeLevel | None, class20_codes, class10_codes) -> FloodBulletin:
    return FloodBulletin(
        level=level,
        class20_codes=tuple(class20_codes),
        class10_codes=tuple(class10_codes),
        river_code="850000",
        river_name="架空川",
        condition="氾濫のおそれ",
    )


@pytest.mark.parametrize(
    ("class20_codes", "class10_codes", "applies"),
    [
        (("1310100",), (), True),
        ((), ("130010",), True),
        (("1310200",), ("130020",), False),
    ],
)
def test_the_forecast_applies_when_either_the_area_or_its_subdivision_is_covered(class20_codes, class10_codes, applies):
    bulletin = _bulletin(ACTIVE, class20_codes=class20_codes, class10_codes=class10_codes)
    assert (extract_active_flood_forecast(bulletin, "1310100", "130010") is not None) is applies


def test_a_lifted_forecast_applies_nowhere():
    """解除の電文（段が無い）を発表中と取ると、もう出ていない洪水予報を出発地点に出し続ける。"""
    bulletin = _bulletin(None, class20_codes=("1310100",), class10_codes=("130010",))
    assert extract_active_flood_forecast(bulletin, "1310100", "130010") is None
