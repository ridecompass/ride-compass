"""`domain/traffic.py`のうち、Pythonで値を返す入口の道の階級（`highway_rank`）と、経路の区間ごとに通る停止要因の場所の数
（`places_passed`）と、道路網に入れる道の決まり（Python と SQL の両方。SQL は DB で実行して答えを見る）。

ここで見ないもの:
- 点のタグから停止要因・補給休憩の種別を引き当てるSQLと、数える種別へ畳むSQL → `test_tag_classification.py`
- 道の通行方向を決めるSQL → `test_resolve_direction.py`
- 停止の待ちが区間の所要時間へ足されること → `test_leg_costs.py`
- 待ちの秒が管理画面から変えた値を読むこと → `test_tuning_overrides.py`
- 階級を比べて交差点の待ちを足すこと → `test_turn_structure.py`
- 停止要因の種別を地図の凡例の行へ写すこと → `test_primary_attributes.py`
"""

import json

import numpy as np
import pytest
from sqlalchemy import text

from app.domain import traffic
from tests.tuning_fixture import TUNED


def test_minor_roads_share_one_rank_below_tertiary_and_above_paths():
    minor = {traffic.highway_rank(h) for h in ("unclassified", "residential", "living_street", "service")}

    assert len(minor) == 1
    assert traffic.highway_rank("cycleway") < minor.pop() < traffic.highway_rank("tertiary")


#: 経路の4区間の、場所の半分の数。出発点がその場所の中のとき: 出発点の場所の半分・何も無い区間・次の場所へ入る・出る。
_STARTING_INSIDE = [1, 0, 1, 1]
#: 出発点が場所の外のとき: 最初の区間の先の端で場所へ入り、次の区間で出る。
_STARTING_OUTSIDE = [1, 1, 0, 0]


@pytest.mark.parametrize(("start_kind", "starting_halves", "expected"), [
    (None, _STARTING_OUTSIDE, [1, 0, 0, 0]),
    *((kind, _STARTING_INSIDE, [0, 0, 1, 0]) for kind in traffic.POI_COUNT_KINDS),
    # 出発点の場所の中を通る区間（両端が中で0）のあと、出る区間が出発点の半分を持つ。
    (next(iter(traffic.POI_COUNT_KINDS)), [0, 1, 0, 1, 1], [0, 0, 0, 1, 0]),
    # 出発点の半分を持つ区間より先に値の無い区間があれば、引くと次の場所が1つ先の区間へずれる。
    (next(iter(traffic.POI_COUNT_KINDS)), [np.nan, 0, 1, 1], [0, 0, 1, 0]),
], ids=lambda value: value if isinstance(value, str) else None)
def test_a_place_counts_once_on_the_first_segment_reaching_it_and_the_place_of_the_start_does_not_count(
        start_kind, starting_halves, expected):
    """区間の小窓の止まる所の数。出発点がその種類の場所の中なら、その場所は数えず、次の場所は先に通る区間に付く。ほかの種類は出発点の
    外から数える（出発点の種類を取り違えると、ほかの種類の最初の場所が消えるか、1つ先の区間へずれる）。"""
    outside = _STARTING_OUTSIDE + [0] * (len(starting_halves) - len(_STARTING_OUTSIDE))
    halves = {kind: starting_halves if kind == start_kind else outside for kind in traffic.POI_COUNT_KINDS}
    start_kinds = traffic.stop_kind_bit(start_kind) if start_kind else 0

    counts = traffic.places_passed({kind: np.array(h) for kind, h in halves.items()}, start_kinds)

    assert {kind: c.tolist() for kind, c in counts.items()} == {
        kind: expected if kind == start_kind else [1] + [0] * (len(expected) - 1) for kind in traffic.POI_COUNT_KINDS}


def test_a_stop_event_takes_its_share_of_the_wait_and_of_the_kickoff_and_a_slowdown_only_part_of_the_kickoff():
    """止まる出来事は 割合 × 待ち を時間に、割合ぶんの漕ぎ出しを体力に数える。減速だけの出来事（車止め・左折の減速）は、巡航速度の
    残る割合から戻すので、漕ぎ出しは（1 − 割合²）回ぶん。値はテストの較正値（信号は割合0.5・待ち42秒、車止めは割合1・
    待ち8秒、左折は割合1、減速で残る速さの割合0.5）から組む。"""
    signal, barrier, left = (traffic.stop_event(*event, TUNED) for event in (("stop", "signal"), ("stop", "barrier"),
                                                                       ("turn", "slow_left")))

    assert (signal.expected_seconds, signal.kickoffs) == pytest.approx((21.0, 0.5))
    assert (barrier.expected_seconds, barrier.kickoffs) == pytest.approx((8.0, 0.75))
    assert left.kickoffs == pytest.approx(0.75)


@pytest.mark.parametrize(("tags", "expected"), [
    # 自転車の札の無い歩道も、歩道橋も道路網に入る（走れるかは探索が決める）。
    ({"highway": "footway"}, True),
    ({"highway": "footway", "bridge": "yes", "layer": "1"}, True),
    ({"highway": "pedestrian", "area": " No "}, True),
    ({"highway": "pedestrian", "area": "no	"}, False),
    # 道でないもの: 工事中の道・面で描いた広場・建物の中の通路。
    ({"highway": "construction"}, False),
    ({"highway": "pedestrian", "area": "yes"}, False),
    ({"highway": "footway", "indoor": "yes"}, False),
])
@pytest.mark.asyncio(loop_scope="module")
async def test_every_way_but_non_roads_enters_the_network_alike_in_python_and_sql(road_graph_engine, tags, expected):
    """取込が頂点を採る道（Python）と、派生が区間にする道（SQL）が食い違うと、区間の端のノードが無くなる。"""
    async with road_graph_engine.connect() as conn:
        in_sql = (await conn.execute(text(f"SELECT {traffic.route_network_way_sql('CAST(:tags AS jsonb)')}"),
                                     {"tags": json.dumps(tags)})).scalar_one()

    assert (traffic.is_route_network_way(tags), in_sql) == (expected, expected)


def test_a_line_without_a_kind_does_not_enter_the_network():
    """取込は種別の無い線のタグも受けるので、その頂点を道路網の点として採らない。SQLの式は種別を持つ道の行だけを読む。"""
    assert not traffic.is_route_network_way({"building": "yes"})
