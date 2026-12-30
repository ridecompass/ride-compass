"""時刻で変わる交通規制を、レグの時間帯ごとに探索の範囲の区間へ当てること（`domain/timed_regulations.py`）。

見るのは、時間帯に組が効く規制の区間だけが通行禁止として探索から除かれること、応答の線の層の値が判定のとおりになること。

ここで見ないもの:
- 組が時間帯に効くかの判断 → `test_traffic_regulation.py`
- レグの費用の合成がこの判定を読むこと → ルート生成の入口のテスト
"""

from datetime import datetime
from types import SimpleNamespace

import numpy as np
import pytest

from app.domain.road_avoidance import AvoidanceLevel, resolve_road_avoidance, road_avoidance_masks
from app.domain.road_classes import EMPTY_ROAD_CLASSES, RoadClassDefinitions, class_columns
from app.domain.search_materials import ColumnsOrEmpty
from app.domain.timed_regulations import TimedRegulations
from app.domain.time_zone import JST
from app.domain.traffic_regulation import BICYCLE_PROHIBITED, REGULATION_KINDS, RegulationKind, RegulationSlot
from tests.road_class_fixture import classification, fact_is, map_layer, road_classes

DEFINITIONS = EMPTY_ROAD_CLASSES
LEVELS: dict[str, AvoidanceLevel] = resolve_road_avoidance({}, DEFINITIONS)
MULTIPLIERS: dict[AvoidanceLevel, float] = {"pass": 1.0, "slight_prefer": 1.0, "prefer": 1.0, "slight_avoid": 2.0, "avoid": 3.0, "exclude": np.inf}
DAYTIME = RegulationSlot(True, hours_from=8 * 60, hours_to=20 * 60)
MORNING = RegulationSlot(True, hours_from=6 * 60, hours_to=7 * 60)


def _regulations(definitions: RoadClassDefinitions = DEFINITIONS,
                 kind: RegulationKind = RegulationKind.TRAFFIC_CLOSURE) -> TimedRegulations:
    """区間0は昼の規制、区間1は朝の規制、区間2はその両方、区間3は規制が無い。区間4は組を持たない
    規制（いつでも全部の車両に効く）。規制はどれも種類`kind`。"""
    network = SimpleNamespace(
        edge_regulation_count=np.array([1, 1, 2, 0, 1]), edge_regulation_start=np.array([0, 1, 2, 4, 4]),
        regulation_index=np.array([0, 1, 0, 1, 2]), regulation_slot_start=np.array([0, 1, 2]),
        regulation_slot_count=np.array([1, 1, 0]), regulation_kind=np.full(3, REGULATION_KINDS.index(kind)),
        regulation_slot_values=np.array([DAYTIME.as_values(), MORNING.as_values()], dtype=np.int16),
        turn_hit_rows=(np.zeros(0, dtype=np.int64),) * 3)
    facts = ColumnsOrEmpty({}, 5, definitions)
    base = road_avoidance_masks(class_columns(definitions, facts, 5), LEVELS, MULTIPLIERS, 5)
    return TimedRegulations(network, np.arange(5), facts, base, definitions, LEVELS, MULTIPLIERS)  # type: ignore[arg-type]


def _at(hour: int) -> datetime:
    return datetime(2026, 11, 24, hour, tzinfo=JST)


@pytest.mark.parametrize("kind", [RegulationKind.TRAFFIC_CLOSURE, RegulationKind.ONE_WAY])
def test_a_closure_excludes_its_edges_only_while_a_slot_is_active(kind):
    """通行止め・一方通行（行は当たった向きの行）は法の決まりなので、組が効く間だけ探索から除く（段は選べない）。組を持たない
    規制は、いつでも除く。"""
    daytime = _regulations(kind=kind).judge(_at(9), (0.0, 0.0))
    night = _regulations(kind=kind).judge(_at(21), (0.0, 0.0))

    assert daytime is not None and night is not None
    assert (daytime.masks.excluded.tolist(), daytime.masks.cost_scale.tolist()) == ([True, False, True, False, True], [1.0] * 5)
    assert (night.masks.excluded.tolist(), night.masks.cost_scale.tolist()) == ([False, False, False, False, True], [1.0] * 5)


@pytest.mark.parametrize(("hours", "closed"), [(1.1, True), (0.8, False), (0.9, True), (2.3, True), (2.5, False)])
def test_a_morning_closure_is_judged_by_the_hours_it_takes_to_arrive_with_the_margin(hours, closed):
    """朝6時から7時の通行止めへ、5時に出て`hours`時間後に着く。着くまでの時間の前後15%のどこかで効けば、通れない。道を探す時に使う
    通れない時間も、同じ答えになる。"""
    regulations = _regulations()

    closings = regulations.closings(_at(5), 24.0, 0.15)

    assert regulations.along(_at(5), np.array([3, 1]), np.array([0.0, hours]), 0.15).closed is closed
    assert bool(((closings.rows == 1) & (closings.begin <= hours) & (hours < closings.end)).any()) is closed


def test_the_search_excludes_only_what_is_closed_throughout_the_interval():
    """朝6時から7時の通行止めは、6時10分から50分の間はずっと通れず、6時半から7時半の間は通れる時もある。"""
    regulations = _regulations()

    assert regulations.judge(_at(5), (7 / 6, 11 / 6)).masks.excluded[1]
    assert not regulations.judge(_at(5), (1.5, 2.5)).masks.excluded[1]


def test_a_road_ridden_twice_is_judged_at_each_passage():
    """1回目は6時前、2回目は6時半に通る道は、通れない。"""
    path = np.array([1, 3, 1])

    assert _regulations().along(_at(5), path, np.array([0.1, 0.5, 1.5]), 0.15).closed
    assert not _regulations().along(_at(5), path, np.array([0.1, 0.2, 0.3]), 0.15).closed


def test_a_map_layer_reading_a_timed_fact_takes_the_value_of_the_interval():
    """管理DBの地図の線の層の区分が時刻で変わる事実を読むなら、規制の当たった区間の層の値はその時間帯の値になる（ルートの区間の帯が
    読む）。規制の当たらない区間は道路網の値のまま（None）。"""
    closed = road_classes({"closed": classification({"closed": [fact_is(RegulationKind.TRAFFIC_CLOSURE.value, BICYCLE_PROHIBITED)]})},
                          map_layers={"closed": map_layer()})

    along = _regulations(closed).along(_at(9), np.arange(5), np.zeros(5), 0.15)

    assert along.layers == [{"closed": "closed"}, {"closed": None}, {"closed": "closed"}, None, {"closed": "closed"}]
    # 応答の区間の`regulation_margin`は、時刻で変わる組を効くとみなした区間（いつでも効く規制は、時刻で変わらない）。
    assert along.timed.tolist() == [True, False, True, False, False]
