"""交通規制の派生（`derive_traffic_regulations.derive`）が、規制を区間へ当てた値。

見るのは、線に沿う区間（折れた線なら区間に沿う所。曲がった区間の片腕だけに沿う線も）と面の中の区間に当たり、規制を横切るだけの短い区間
・長い線の端が少しはみ出しただけの隣の区間には当たらず、上下線の両側が帯に入れば両側に当たること、1つの区間に2つの
規制が当たれば両方を持つこと、普段は効かない通行止めの書き方と徐行場所を当てないこと、
一方通行が走れる向きに沿って片向きに当たり（指定と禁止の書き分け・群馬の逆の読み方も）、物理で走れない上下線の反対側へは当たらないこと、
交差点の手前の点の規制（曲がる所・一時停止）が規制地点に一番近い区間の、規制地点に近い端へ向かう向きに当たり（物理で片向きの道を
走れない向きなら当たらず）、規制地点が交差点中央部
なら進入方向の点に一番近い区間に当たること、
点の規制が規制地点に一番近い区間に当たること、
高架とその下のつながらない別の道へ重なって分かれた線は当てず、当てる区間でつながれば当てること、
規制の条件の組を畳まずに持つこと、地図の参考の層が JARTIC の当たりを描く形（区間の線か、止まる区間の端の点）と組で読み、ルートと所要時間は
OSM の規制の当たりだけを読むこと、
OSM の曲がりの禁止の関係が経由の点で入る区間から出る区間への曲がりに当たること（`no_*`はその出口、`only_*`はほかの出口の全部）。

ここで見ないもの:
- 規制1件がいつ・誰に効くかの判断 → `test_traffic_regulation.py`
"""

import logging
from logging.handlers import BufferingHandler

import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncSession
import shapely
from shapely.geometry import LineString, Point, Polygon

from app.batch import derive_topology, derive_traffic_regulations, derive_way_directions, osm_regulation_hits
from app.batch.ingest import SourceRecord
from app.batch.source_adapters.osm_pbf import relation_payload
from app.domain.region import BoundingBox
from app.domain.road_classes import EMPTY_ROAD_CLASSES
from app.infrastructure.road_graph_repository import RoadGraphRepository
from app.domain.traffic_regulation import (HOLIDAY_BIT, REGULATION_KINDS, REGULATION_SPECS, RegulationKind, RegulationPlace, RegulationSlot,
                                          weekday_bits)
from tests.source_ingest import ingest_records, jartic_regulation, stage_tuning, way_record

# moduleスコープのroad_graph_engine（conftest.py）の上のDBを使うため、.claude/rules/testing-backend.mdのパターン2どおり
# loop_scope="module"が必須。
pytestmark = pytest.mark.asyncio(loop_scope="module")

LAT = 35.68
#: 道の長さ（経度の差。約90m）。
LENGTH = 0.001
#: 交差点の中の区間ほどの短い道の長さ（経度の差。約9m）。
SHORT_LENGTH = 0.0001
#: 線の規制を道からずらす幅（緯度の差。約5m）。
OFFSET = 0.000045
#: 上下線の2本の間隔（緯度の差。約5m）。片側の南に沿う線の帯に、反対側も入る。
CARRIAGEWAY_GAP = 0.000045
(ALONG, INSIDE, SHORT_CROSSED, BENT, DIVIDED, DIVIDED_OPPOSITE, SPILL, SPILL_NEXT,
 ONE_WAY_ALONG, ONE_WAY_AGAINST, REVERSED_PREFECTURE, CORNER) = range(1, 13)
#: 地面の道と、その東の端で南へ折れる道と、地面の道の東の半分の真上（北へ約6m）から東へ道の長さの2倍先まで続く、つながらない
#: 別の道の高架。
STACK_GROUND, STACK_SOUTH, STACK_BRIDGE, STACK_GAP = 24, 36, 35, 0.000054
#: 地面の道と、その西の端から斜めに上がる坂と、坂の上から地面の道の東の半分の真上を東へ続く高架（地面の道と坂でつながる）。
JOINED_GROUND, JOINED_RAMP, JOINED_BRIDGE = 40, 41, 42
#: 線を道から離す幅（緯度の差。約2m）。
NEAR = 0.000018
#: 線が隣の区間へはみ出す長さ（経度の差。約5m）。
SPILL_OVER = 0.000055
#: 都道府県コード（配布の値）。
PREFECTURE = "13"
#: 区分 D の車両のコードの「その他」の位。
OTHER_VEHICLES_D = "100000000000000"
CARRIAGEWAY = {"highway": "primary", "oneway": "yes", "name": "上下線の道"}
#: OSM が西から東への一方通行と書く、上下線でない道。物理では両方向に走れる。
OSM_ONE_WAY = {"highway": "residential", "oneway": "yes"}
#: 指定・禁止方向の別コード。指定は線の点の並びの向きが走れる向き、禁止はその逆が走れる向き。
TRAVEL_ALONG, TRAVEL_AGAINST = {"指定・禁止方向の別コード": "2"}, {"指定・禁止方向の別コード": "1"}
#: 一方通行の向きが OSM と逆に読める都道府県と、配布の説明書の逆に向きを書く都道府県（群馬）。
OTHER_PREFECTURE, REVERSED = "14", "11"
#: 十字路の4本の道（どれも交差点から外へ向けて描く）と、交差点のノード・交差点の位置。
TURN_SOUTH, TURN_NORTH, TURN_EAST, TURN_WEST = 31, 32, 33, 34
JUNCTION_NODE, JUNCTION = 3000, (139.95, LAT)
#: 交差点から南へ約15m（規制地点）の緯度の差。
SIGN_SOUTH = 0.000135
#: 交差点中央部の規制地点の進入方向の点の、交差点から西への経度の差（約30m）。
APPROACH_WEST = 0.00033


def _turn_arm(way_id: int) -> tuple[tuple[float, float], tuple[float, float]]:
    """十字路の道`way_id`の両端（交差点から外へ）。"""
    dx, dy = {TURN_SOUTH: (0, -1), TURN_NORTH: (0, 1), TURN_EAST: (1, 0), TURN_WEST: (-1, 0)}[way_id]
    return JUNCTION, (JUNCTION[0] + dx * LENGTH, JUNCTION[1] + dy * LENGTH)


def _coordinates(*points: tuple[float, float]) -> str:
    return ";".join(f"{lon} {lat}" for lon, lat in points)


def _turn(key: str) -> SourceRecord:
    """十字路の南の道の上の、北へ進む指定方向外進行禁止。"""
    lon, lat = JUNCTION
    return _regulation(key, Point(lon, lat - SIGN_SOUTH), RegulationKind.TURN_PROHIBITION)


def _road(way_id: int) -> tuple[tuple[float, float], tuple[float, float]]:
    """道`way_id`の両端。道どうしは道の長さより離して東西に並べる。上下線の反対側は、片側の北に逆向きに並べる。
    はみ出す先の道は、はみ出す元の道の東の端から東へ続ける。"""
    if way_id == SPILL_NEXT:
        (_, lat), (lon1, _) = _road(SPILL)
        return (lon1, lat), (lon1 + LENGTH, lat)
    if way_id == STACK_BRIDGE:
        (lon0, lat), _ = _road(STACK_GROUND)
        return (lon0 + LENGTH / 2, lat + STACK_GAP), (lon0 + 3 * LENGTH, lat + STACK_GAP)
    if way_id in (JOINED_RAMP, JOINED_BRIDGE):
        (lon0, lat), _ = _road(JOINED_GROUND)
        top = (lon0 + LENGTH / 2, lat + STACK_GAP)
        return ((lon0, lat), top) if way_id == JOINED_RAMP else (top, (lon0 + 3 * LENGTH, lat + STACK_GAP))
    if way_id == STACK_SOUTH:
        _, (lon1, lat) = _road(STACK_GROUND)
        return (lon1, lat), (lon1, lat - LENGTH)
    if way_id == DIVIDED_OPPOSITE:
        (lon0, lat), (lon1, _) = _road(DIVIDED)
        return (lon1, lat + CARRIAGEWAY_GAP), (lon0, lat + CARRIAGEWAY_GAP)
    west = 139.70 + way_id * 0.01
    return (west, LAT), (west + (SHORT_LENGTH if way_id == SHORT_CROSSED else LENGTH), LAT)


def _regulation(key: str, shape, kind: RegulationKind = RegulationKind.PEDESTRIAN_ROAD, code: str | None = None,
                **attrs: str) -> SourceRecord:
    """規制1件（既定は歩行者用道路。都道府県は`PREFECTURE`）。"""
    return jartic_regulation(key, shape, kind, PREFECTURE, code=code, **attrs)


def _along(way_id: int, start: float = 0.0, end: float = 1.0, beyond: float = 0.0) -> LineString:
    """道の南に沿う線。道の長さの`start`から`end`まで（西の端が0）で、東の端の先へ経度`beyond`だけ延ばす。"""
    (lon0, lat), (lon1, _) = _road(way_id)
    return LineString([(lon0 + (lon1 - lon0) * start, lat - OFFSET), (lon0 + (lon1 - lon0) * end + beyond, lat - OFFSET)])


def _beside(way_id: int, at: float) -> Point:
    """道の南に`OFFSET`だけ離れた点。道の長さの`at`の所（西の端が0）。"""
    (lon0, lat), (lon1, _) = _road(way_id)
    return Point(lon0 + (lon1 - lon0) * at, lat - OFFSET)


def _corner() -> list[tuple[float, float]]:
    """道`CORNER`の形: 東へ道の長さだけ進み、北へ道の長さの0.8倍だけ曲がる（東の腕だけで区間の長さの当てる割合に届き、
    区間の両端を結ぶ向きは、東の腕から大きくずれる）。"""
    start, end = _road(CORNER)
    return [start, end, (end[0], end[1] + 0.8 * LENGTH)]


def _stacked() -> LineString:
    """地面の道の脇を通り、地面の道が南へ折れる所から高架の脇を東へ続く線。地面の道が離れて高架だけが近い所で並びが切れ、
    地面の道と高架の両方へ写る。"""
    (lon0, lat), (lon1, _) = _road(STACK_GROUND)
    return LineString([(lon0, lat - NEAR), (lon1, lat - NEAR), (lon0 + 3 * LENGTH, lat + STACK_GAP + NEAR)])


def _bent(way_id: int) -> LineString:
    """道に沿ってから北へ折れて道の長さの2倍だけ続く線。"""
    (lon0, lat), (lon1, _) = _road(way_id)
    return LineString([(lon0, lat + OFFSET), (lon1, lat + OFFSET), (lon1, lat + OFFSET + 2 * LENGTH)])


def _around(way_id: int) -> Polygon:
    (lon0, lat), (lon1, _) = _road(way_id)
    return Polygon([(lon0 - 0.0005, lat - 0.0005), (lon1 + 0.0005, lat - 0.0005),
                    (lon1 + 0.0005, lat + 0.0005), (lon0 - 0.0005, lat + 0.0005)])


def _across(way_id: int) -> LineString:
    (lon0, lat), (lon1, _) = _road(way_id)
    middle = (lon0 + lon1) / 2
    return LineString([(middle, lat - 0.001), (middle, lat + 0.001)])


#: 当たりの行のうち、JARTIC の規制の行だけを選ぶ条件。
_JARTIC = " AND regulation_id IN (SELECT regulation_id FROM traffic_regulations WHERE source = 'jartic')"
#: 規制のうち、OSM の道のタグから作った規制だけを選ぶ条件（規制の表を`r`で置く）。
_OSM_WAYS = "r.source = 'osm' AND r.regulation_id LIKE 'osm-way-%'"
#: OSM のタグから規制を作る道。私道・平日の朝だけの通行止め（本番の書き方）・読めない時間帯つきの通行止めと、
#: 自転車を許す車両通行止め（規制を作らない）。
OSM_PRIVATE, OSM_SCHOOL_ROAD, OSM_UNREADABLE, OSM_BICYCLE_OPEN = 20, 21, 22, 26
OSM_WAY_TAGS = {OSM_PRIVATE: {"highway": "residential", "access": "private"},
                OSM_BICYCLE_OPEN: {"highway": "residential", "vehicle": "no", "bicycle": "yes"},
                OSM_SCHOOL_ROAD: {"highway": "residential", "access:conditional": "no @ (Mo-Fr 07:30-08:30; Sa,Su,PH off)"},
                OSM_UNREADABLE: {"highway": "residential", "access:conditional": "no @ (sunrise-sunset)"}}


#: 十字路の OSM の曲がりの禁止の関係 → (from の道, to の道の並び, タグ)。経由はどれも交差点のノード。
OSM_RESTRICTIONS = {
    # 南から北へ入って西への左折の禁止。
    9001: (TURN_SOUTH, (TURN_WEST,), {"restriction": "no_left_turn"}),
    # 東から入って直進（西）のみ。南・北と、東の道への折り返しを禁じる。
    9002: (TURN_EAST, (TURN_WEST,), {"restriction": "only_straight_on"}),
    # 自転車を除く禁止は作らない。
    9003: (TURN_SOUTH, (TURN_EAST,), {"restriction": "no_right_turn", "except": "bicycle"}),
    # 経由の点を通らない道からの禁止は、作るが当たらない。
    9004: (ALONG, (TURN_WEST,), {"restriction": "no_left_turn"}),
    # 平日の朝だけの、北から入って西への右折の禁止。
    9005: (TURN_NORTH, (TURN_WEST,), {"restriction:conditional": "no_right_turn @ (Mo-Fr 07:00-09:00)"}),
    # 西から入って、東か北へ出るのみ（to が2本・同じ道が2回）。南と、西の道への折り返しを禁じる。
    9006: (TURN_WEST, (TURN_EAST, TURN_NORTH, TURN_EAST), {"restriction": "only_straight_on"}),
}


def _restriction_record(relation_id: int) -> SourceRecord:
    """十字路の OSM の曲がりの禁止の関係1本（`OSM_RESTRICTIONS`）。"""
    from_way, to_ways, tags = OSM_RESTRICTIONS[relation_id]
    members = [("w", "from", from_way), ("n", "via", JUNCTION_NODE), *(("w", "to", to_way) for to_way in to_ways)]
    return SourceRecord(natural_key=str(relation_id), geom_wkb=shapely.to_wkb(Point(JUNCTION)),
                        attrs={"type": "restriction", **tags}, payload=relation_payload(members))


#: 戻りの道が道の端から離れる幅（経度の差。約180m）と高さ（緯度の差。約330m）。規制の線・面・点から十分に離れる。
BACK_WIDTH, BACK_HEIGHT = 0.002, 0.003


def _back(way_id: int, start: tuple[int, tuple[float, float]], via: list[tuple[float, float]],
          end: tuple[int, tuple[float, float]]) -> SourceRecord:
    """ノード`start`から`via`を回ってノード`end`へ戻る、規制の無い道（区間を作る段は行き止まりの枝を道路網に入れないので、
    見本の道を輪にする）。(ノードid, 位置) で端を渡す。"""
    back = way_id + 1000
    return way_record(back, [start[1], *via, end[1]], [start[0], *(back * 10 + k for k in range(len(via))), end[0]])


def _around_back(way_id: int, west: tuple[int, tuple[float, float]], east: tuple[int, tuple[float, float]],
                 side: int = 1) -> SourceRecord:
    """東の端から東へ、西の端から西へ`BACK_WIDTH`離れ、`side`の向き（1は北、-1は南）へ`BACK_HEIGHT`離れた所を回って戻る道。"""
    (_, (west_lon, west_lat)), (_, (east_lon, east_lat)) = west, east
    return _back(way_id, east, [(east_lon + BACK_WIDTH, east_lat + side * BACK_HEIGHT),
                                (west_lon - BACK_WIDTH, west_lat + side * BACK_HEIGHT)], west)


def _backs() -> list[SourceRecord]:
    """見本の道ごとの戻りの道。曲がる線の規制（北へ折れる）を持つ道は南を回り、上下線は2本で、十字路は隣の腕の端どうしで、
    高架は輪どうしがつながらないように閉じる。"""
    def end(way_id: int, k: int, node: int) -> tuple[int, tuple[float, float]]:
        return node, _road(way_id)[k]

    plain = [_around_back(w, end(w, 0, w * 10), end(w, 1, w * 10 + 1), -1 if w == BENT else 1)
             for w in (ALONG, INSIDE, SHORT_CROSSED, BENT, ONE_WAY_ALONG, ONE_WAY_AGAINST, REVERSED_PREFECTURE, *OSM_WAY_TAGS)]
    corner = _corner()
    (lon0, lat), (lon1, _) = _road(DIVIDED)
    top = lat + CARRIAGEWAY_GAP + BACK_HEIGHT
    (ground_west, ground_lat), (ground_east, _) = _road(STACK_GROUND)
    bridge_west, bridge_east = _road(STACK_BRIDGE)
    (joined_west, joined_lat), (joined_east, _) = _road(JOINED_GROUND)
    joined_top = _road(JOINED_BRIDGE)[1]
    lon, lat_j = JUNCTION
    return [
        *plain,
        _around_back(CORNER, (CORNER * 10, corner[0]), (CORNER * 10 + 1, corner[-1])),
        _around_back(SPILL, end(SPILL, 0, SPILL * 10), end(SPILL_NEXT, 1, SPILL_NEXT * 10 + 1)),
        _back(DIVIDED, end(DIVIDED, 1, DIVIDED * 10 + 1), [(lon1 + BACK_WIDTH, top)], end(DIVIDED_OPPOSITE, 0, DIVIDED_OPPOSITE * 10)),
        _back(DIVIDED_OPPOSITE, end(DIVIDED_OPPOSITE, 1, DIVIDED_OPPOSITE * 10 + 1), [(lon0 - BACK_WIDTH, top)],
              end(DIVIDED, 0, DIVIDED * 10)),
        _back(STACK_GROUND, end(STACK_SOUTH, 1, STACK_SOUTH * 10 + 1), [(ground_west, ground_lat - LENGTH)],
              (STACK_GROUND * 10, (ground_west, ground_lat))),
        _back(STACK_BRIDGE, (STACK_BRIDGE * 10 + 1, bridge_east),
              [(bridge_east[0], bridge_east[1] + BACK_HEIGHT), (bridge_west[0], bridge_west[1] + BACK_HEIGHT)],
              (STACK_BRIDGE * 10, bridge_west)),
        _back(JOINED_GROUND, (JOINED_BRIDGE * 10 + 1, joined_top),
              [(joined_top[0], joined_lat - LENGTH), (joined_east, joined_lat - LENGTH)], (JOINED_GROUND * 10 + 1, (joined_east, joined_lat))),
        _back(TURN_SOUTH, (JUNCTION_NODE + TURN_SOUTH, _turn_arm(TURN_SOUTH)[1]), [(lon + LENGTH, lat_j - LENGTH)],
              (JUNCTION_NODE + TURN_EAST, _turn_arm(TURN_EAST)[1])),
        _back(TURN_NORTH, (JUNCTION_NODE + TURN_NORTH, _turn_arm(TURN_NORTH)[1]), [(lon - LENGTH, lat_j + LENGTH)],
              (JUNCTION_NODE + TURN_WEST, _turn_arm(TURN_WEST)[1])),
    ]


@pytest_asyncio.fixture(scope="module", loop_scope="module")
async def derive_logs():
    """段が出したログ（モジュールで1回だけ流す段の分を、テストをまたいで読む）。"""
    handler = BufferingHandler(capacity=1000)
    logger = osm_regulation_hits.logger
    level = logger.level
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)
    yield handler.buffer
    logger.setLevel(level)
    logger.removeHandler(handler)


@pytest_asyncio.fixture(scope="module", loop_scope="module")
async def derived(derive_conn, derive_logs):
    """道を取り込んで区間と道の向きまで作り、規制を取り込んで段を流した状態の接続。"""
    ways = (ALONG, INSIDE, SHORT_CROSSED, BENT, DIVIDED, DIVIDED_OPPOSITE, SPILL, SPILL_NEXT,
            ONE_WAY_ALONG, ONE_WAY_AGAINST, REVERSED_PREFECTURE)
    await ingest_records("osm_way", [
        way_record(w, _road(w), [SPILL * 10 + 1 if w == SPILL_NEXT else w * 10, w * 10 + 1],
                   CARRIAGEWAY if w in (DIVIDED, DIVIDED_OPPOSITE) else OSM_ONE_WAY if w in (ONE_WAY_ALONG, ONE_WAY_AGAINST)
                   else None)
        for w in ways] + [way_record(CORNER, _corner(), [CORNER * 10, CORNER * 100 + 5, CORNER * 10 + 1]),
                          way_record(STACK_GROUND, _road(STACK_GROUND), [STACK_GROUND * 10, STACK_GROUND * 10 + 1],
                                     {"highway": "primary", "name": "下の道"}),
                          way_record(STACK_SOUTH, _road(STACK_SOUTH), [STACK_GROUND * 10 + 1, STACK_SOUTH * 10 + 1],
                                     {"highway": "residential"}),
                          way_record(STACK_BRIDGE, _road(STACK_BRIDGE), [STACK_BRIDGE * 10, STACK_BRIDGE * 10 + 1],
                                     {"highway": "primary", "name": "高架の道", "bridge": "yes", "layer": "1"}),
                          way_record(JOINED_GROUND, _road(JOINED_GROUND), [JOINED_GROUND * 10, JOINED_GROUND * 10 + 1],
                                     {"highway": "primary", "name": "下の道"}),
                          way_record(JOINED_RAMP, _road(JOINED_RAMP), [JOINED_GROUND * 10, JOINED_BRIDGE * 10],
                                     {"highway": "primary_link"}),
                          way_record(JOINED_BRIDGE, _road(JOINED_BRIDGE), [JOINED_BRIDGE * 10, JOINED_BRIDGE * 10 + 1],
                                     {"highway": "primary", "name": "高架の道", "bridge": "yes", "layer": "1"})]
        + [way_record(w, _turn_arm(w), [JUNCTION_NODE, JUNCTION_NODE + w]) for w in (TURN_SOUTH, TURN_NORTH, TURN_EAST, TURN_WEST)]
        + [way_record(w, _road(w), [w * 10, w * 10 + 1], tags) for w, tags in OSM_WAY_TAGS.items()]
        + _backs(),
        conn=derive_conn)
    await derive_topology.derive(derive_conn, road_classes=EMPTY_ROAD_CLASSES)
    await derive_way_directions.derive(derive_conn, **stage_tuning("directions"))
    await ingest_records("jartic_regulation", [
        # 対象の車両が無い規制は、自転車も対象。同じ道に沿う、走れる向きを書かない一方通行は当てない。
        _regulation("along", _along(ALONG)),
        # 同じ道に沿う徐行場所（共通規制種別コード61）。ルートも地図も読まないので、区間へ当てない。
        _regulation("slow", _along(ALONG), code="61"),
        _regulation("one_way", _along(ALONG), RegulationKind.ONE_WAY),
        # 面の中の区間には、自動車だけの通行止め（「その他」の車両を除く）と、時間帯の自転車も対象の規制が当たり、
        # 「その他」の車両を除くだけの通行止めは当たらない。
        _regulation("around", _around(INSIDE), RegulationKind.TRAFFIC_CLOSURE,
                    **{"対象車両コード1_A": "10", "除外車両コード1_D": OTHER_VEHICLES_D}),
        _regulation("around_timed", _around(INSIDE), **{"規制時間1_開始": "800", "規制時間1_終了": "2000"}),
        _regulation("around_disaster", _around(INSIDE), RegulationKind.TRAFFIC_CLOSURE, **{"除外車両コード1_D": OTHER_VEHICLES_D}),
        _regulation("short_across", _across(SHORT_CROSSED)),
        # 歩行者用道路は、「その他」の車両を除くだけでも当たる。
        _regulation("bent", _bent(BENT), **{"除外車両コード1_D": OTHER_VEHICLES_D}),
        # 線はどれも西から東へ引く。OSM の向き（東へ）と同じ向き・逆の向き・群馬の書き方の一方通行。
        _regulation("one_way_along", _along(ONE_WAY_ALONG), RegulationKind.ONE_WAY, **TRAVEL_ALONG),
        _regulation("one_way_against", _along(ONE_WAY_AGAINST), RegulationKind.ONE_WAY,
                    **{**TRAVEL_AGAINST, "都道府県コード": OTHER_PREFECTURE}),
        _regulation("one_way_reversed", _along(REVERSED_PREFECTURE), RegulationKind.ONE_WAY,
                    **{**TRAVEL_ALONG, "都道府県コード": REVERSED}),
        # 上下線の片側（東へ走る側）に沿う、東へ走れる一方通行と通行止め。帯は西へ走る反対側にも掛かる。
        _regulation("divided_one_way", _along(DIVIDED), RegulationKind.ONE_WAY, **TRAVEL_ALONG),
        _regulation("divided", _along(DIVIDED), RegulationKind.TRAFFIC_CLOSURE),
        # 曲がった区間の東の腕だけに沿う線。
        _regulation("corner", _along(CORNER)),
        _regulation("spill", _along(SPILL, beyond=SPILL_OVER)),
        # 地面の道と、その真上を並走する別の道の高架へ分かれて写る線。どちらの段の規制か決まらないので写さない。
        _regulation("stacked", _stacked()),
        # 坂を上って高架を東へ続く線。下の道にも重なるが、当てる区間（坂）で高架とつながるので、全部に当てる。
        _regulation("joined", LineString([(lon - NEAR, lat - NEAR) for lon, lat in _road(JOINED_RAMP)]
                                         + [(_road(JOINED_BRIDGE)[1][0], _road(JOINED_BRIDGE)[1][1] - NEAR)])),
        # 十字路の南の道の上の左折のみ。
        _turn("turn_left_only"),
        # 十字路の一時停止。南の道の上の点、北の道の交差点から遠い所（北の端の近く）の点と、交差点中央部の点
        # （進入方向の点は、交差点に重なる点と西の道の上の点）。
        _regulation("stop_south", Point(JUNCTION[0], JUNCTION[1] - SIGN_SOUTH), RegulationKind.STOP),
        _regulation("stop_far", Point(JUNCTION[0], JUNCTION[1] + LENGTH * 0.9), RegulationKind.STOP),
        _regulation("stop_center", Point(JUNCTION), RegulationKind.STOP,
                    **{"進入方向(座標)": _coordinates(JUNCTION, (JUNCTION[0] - APPROACH_WEST, JUNCTION[1]))}),
        # 上下線の片側（東へだけ走れる）の西の端の近くの一時停止。近い端（西）へ向かう向きには走れないので当てない。
        _regulation("stop_against_one_way", _beside(DIVIDED, 0.1), RegulationKind.STOP),
        # 上下線の片側の近くの踏切の点。
        _regulation("crossing_point", _beside(DIVIDED, 0.5), RegulationKind.RAILWAY_CROSSING_CLOSURE),
    ], conn=derive_conn)
    await ingest_records("osm_restriction", [_restriction_record(r) for r in OSM_RESTRICTIONS], conn=derive_conn)
    await derive_traffic_regulations.derive(derive_conn, **stage_tuning("traffic_regulations"))
    return derive_conn


async def test_regulations_reach_edges_along_lines_and_inside_areas(derived):
    """向きを持たない規制は両向きに効き（`forward`が無い）、一方通行は走れる向きの逆にだけ効く（`forward`が真なら道の形の向き。線はどれも道の形の向きに引く）。
    上下線の片側に沿う通行止めは帯に入る反対側にも当たり、一方通行は物理で走れない反対側へは当たらない。"""
    rows = await derived.fetch(
        f"SELECT osm_way_id, regulation_id, forward FROM edge_traffic_regulations WHERE place = '{RegulationPlace.EDGE.value}'{_JARTIC}")

    assert sorted(tuple(row) for row in rows) == sorted([
        (ALONG, "along", None), (INSIDE, "around", None), (INSIDE, "around_timed", None),
        (BENT, "bent", None), (DIVIDED, "divided", None), (DIVIDED_OPPOSITE, "divided", None), (DIVIDED, "divided_one_way", False),
        (SPILL, "spill", None), (CORNER, "corner", None),
        (JOINED_GROUND, "joined", None), (JOINED_RAMP, "joined", None), (JOINED_BRIDGE, "joined", None),
        (ONE_WAY_ALONG, "one_way_along", False), (ONE_WAY_AGAINST, "one_way_against", True),
        (REVERSED_PREFECTURE, "one_way_reversed", True), (DIVIDED, "crossing_point", None)])


async def test_a_sign_before_a_junction_reaches_the_nearest_edge_toward_its_near_end(derived):
    """曲がる所・一時停止は、規制地点に一番近い区間の、規制地点に近い端へ向かって通る向きに当たる（十字路の道はどれも交差点から外へ
    描くので、交差点の近くの点は道の形の逆、北の端の近くの点は道の形の向き）。曲がる所は出る区間を持たない。交差点中央部の点は、
    交差点に重ならない進入方向の点（西の道の上）に一番近い区間に当たる。"""
    rows = await derived.fetch(
        "SELECT osm_way_id, regulation_id, place, forward, exit_osm_way_id FROM edge_traffic_regulations"
        f" WHERE place <> '{RegulationPlace.EDGE.value}'{_JARTIC}")
    turn, end = RegulationPlace.TURN.value, RegulationPlace.EDGE_END.value

    assert sorted(tuple(row) for row in rows) == sorted([
        (TURN_SOUTH, "turn_left_only", turn, False, None), (TURN_SOUTH, "stop_south", end, False, None),
        (TURN_NORTH, "stop_far", end, True, None),
        (TURN_WEST, "stop_center", end, False, None)])


async def test_each_regulation_keeps_its_kind_and_shape(derived):
    """規制は種類と配布の形を持ち、読む側は種類ごとに材料の値を決める。当たりの行も規制の種類を持つ。"""
    regulations = {row["regulation_id"]: (row["kind"], row["shape"])
                   for row in await derived.fetch("SELECT regulation_id, kind, shape FROM traffic_regulations")}
    hit_kinds = {row["regulation_id"]: row["kind"] for row in await derived.fetch(
        "SELECT regulation_id, kind FROM edge_traffic_regulations WHERE regulation_id IN ('divided', 'one_way_along')")}

    assert ([regulations[key] for key in ("along", "around", "divided", "one_way", "turn_left_only", "crossing_point")],
            hit_kinds) == (
        [(RegulationKind.PEDESTRIAN_ROAD.value, "line"), (RegulationKind.TRAFFIC_CLOSURE.value, "area"),
         (RegulationKind.TRAFFIC_CLOSURE.value, "line"), (RegulationKind.ONE_WAY.value, "line"),
         (RegulationKind.TURN_PROHIBITION.value, "point"), (RegulationKind.RAILWAY_CROSSING_CLOSURE.value, "point")],
        {"divided": RegulationKind.TRAFFIC_CLOSURE.value, "one_way_along": RegulationKind.ONE_WAY.value})


async def test_the_conditions_of_a_regulation_are_kept_as_its_slots(derived):
    """組を持たない規制は組の行を持たず、組を持つ規制は組の値をそのまま持つ。"""
    rows = await derived.fetch("SELECT * FROM traffic_regulation_slots WHERE regulation_id IN ('along', 'around', 'around_timed')")

    assert {row["regulation_id"]: RegulationSlot(**{k: v for k, v in dict(row).items() if k not in ("regulation_id", "slot")})
            for row in rows} == {
        "around": RegulationSlot(False),
        "around_timed": RegulationSlot(True, hours_from=8 * 60, hours_to=20 * 60),
    }


async def test_the_reference_layer_reads_jartic_hits_in_the_shapes_it_draws(derived, road_graph_engine):
    """地図の参考の層は JARTIC の規制だけを読む（ルートが守る OSM の規制と重ねない）。区間に当たる規制は区間の線で、一時停止は止まる向きに
    通って着く区間の端（十字路の道は交差点から外へ描くので、交差点の点）で描き、自転車を対象にしない規制を除くために条件の組も、地図が道の太さの外へ
    ずらすために区間の道の種別も読む。点を読まないとき（引いたズーム）は、区間に当たる規制だけを読む。"""
    bbox = BoundingBox(min_latitude=LAT - 0.05, min_longitude=139.0, max_latitude=LAT + 0.05, max_longitude=141.0)
    # 段を流した表をファイルのテストで分け合うので、後で全行を消す`road_graph_session`は使わない。
    async with AsyncSession(road_graph_engine) as session:
        hits, slots = await RoadGraphRepository(session).get_reference_regulations(bbox, points=True)
        lines, _ = await RoadGraphRepository(session).get_reference_regulations(bbox, points=False)
    shapes = {(hit.regulation_id, hit.osm_way_id): (hit.place, hit.forward, shapely.from_wkb(hit.shape), hit.highway) for hit in hits}

    assert ([key for key in shapes if key[0].startswith("osm-")], shapes[("along", ALONG)], shapes[("stop_south", TURN_SOUTH)],
            slots["around_timed"], sorted((hit.regulation_id, hit.osm_way_id) for hit in lines)) == (
        [], (RegulationPlace.EDGE, None, LineString(_road(ALONG)), "cycleway"),
        (RegulationPlace.EDGE_END, False, Point(JUNCTION), "cycleway"),
        [RegulationSlot(True, hours_from=8 * 60, hours_to=20 * 60)],
        sorted((hit.regulation_id, hit.osm_way_id) for hit in hits if hit.place is RegulationPlace.EDGE))


async def test_routes_read_only_osm_regulations(derived, road_graph_engine):
    """ルートと所要時間が読む規制（道路網の配列の元）は出どころ OSM の規制だけで、JARTIC の規制だけが当たる区間（沿う線・面の中・
    一方通行）と曲がる所（左折のみ）は入らない。"""
    async with AsyncSession(road_graph_engine) as session:
        network = await RoadGraphRepository(session).get_network_regulations()
    kinds = [REGULATION_KINDS[network.regulation_kind[r]] for r in network.hit_regulation]

    assert (sorted(zip(network.hit_way.tolist(), kinds)), sorted({(int(t[0]), int(t[3])) for t in network.turns})) == (
        sorted([(OSM_PRIVATE, RegulationKind.TRAFFIC_CLOSURE), (OSM_SCHOOL_ROAD, RegulationKind.TRAFFIC_CLOSURE),
                (ONE_WAY_ALONG, RegulationKind.ONE_WAY), (ONE_WAY_AGAINST, RegulationKind.ONE_WAY)]),
        sorted({(TURN_SOUTH, TURN_WEST), (TURN_EAST, TURN_SOUTH), (TURN_EAST, TURN_NORTH), (TURN_EAST, TURN_EAST),
                (TURN_NORTH, TURN_WEST), (TURN_WEST, TURN_SOUTH), (TURN_WEST, TURN_WEST)}))


async def test_the_road_network_keeps_the_jartic_regulations_bicycles_are_bound_by(derived, road_graph_engine):
    """道と区間の事実が見せる台帳の規制（道路網の配列の元）は、出どころ JARTIC の規制のうち普通自転車も対象のものの全部の当たり
    （区間・区間の終わり・曲がる所）で、当たりごとに効く向きと曲がる先、規制の種類の名前と効く時の文と当たる所を持つ。"""
    async with AsyncSession(road_graph_engine) as session:
        references = await RoadGraphRepository(session).get_reference_regulations_of_network()
    hits = await derived.fetch(
        "SELECT regulation_id, kind, osm_way_id, forward, exit_osm_way_id FROM edge_traffic_regulations WHERE true" + _JARTIC)
    when = {"around_timed": "8:00〜20:00"}

    assert sorted(zip(references.hit_way.tolist(), references.hit_forward.tolist(), references.hit_exit_way.tolist(),
                      (references.notes[note] for note in references.hit_note.tolist()))) == sorted(
        (row["osm_way_id"], -1 if row["forward"] is None else int(row["forward"]), row["exit_osm_way_id"] or -1,
         (spec.label, when.get(row["regulation_id"], "いつも"), spec.place.value))
        for row in hits if row["regulation_id"] != "around"
        for spec in (REGULATION_SPECS[RegulationKind(row["kind"])],))


async def test_osm_tags_become_regulations_on_the_edges_they_bind(derived, derive_logs):
    """OSM の通行止め（時間帯つきは組に読み替える）と一方通行（物理で片向きの上下線を除く）は、出どころ OSM の規制として道の
    区間へ当たる。読めない時間帯つきの値は規制にせず数える。"""
    hits = await derived.fetch(
        "SELECT h.osm_way_id, h.regulation_id, h.place, h.forward FROM edge_traffic_regulations h"
        f" JOIN traffic_regulations r USING (regulation_id) WHERE {_OSM_WAYS}")
    slots = await derived.fetch(
        f"SELECT s.* FROM traffic_regulation_slots s JOIN traffic_regulations r USING (regulation_id) WHERE {_OSM_WAYS}")
    [counted] = [record.args for record in derive_logs if record.msg.startswith("OSM の交通規制")]
    closure, one_way, edge = RegulationKind.TRAFFIC_CLOSURE.value, RegulationKind.ONE_WAY.value, RegulationPlace.EDGE.value

    assert (sorted(tuple(row) for row in hits), {row["regulation_id"]: RegulationSlot(
        **{k: v for k, v in dict(row).items() if k not in ("regulation_id", "slot")}) for row in slots}, counted[1:]) == (sorted([
            (OSM_PRIVATE, f"osm-way-{OSM_PRIVATE}-{closure}", edge, None),
            (OSM_SCHOOL_ROAD, f"osm-way-{OSM_SCHOOL_ROAD}-{closure}", edge, None),
            (ONE_WAY_ALONG, f"osm-way-{ONE_WAY_ALONG}-{one_way}", edge, False),
            (ONE_WAY_AGAINST, f"osm-way-{ONE_WAY_AGAINST}-{one_way}", edge, False)]),
        {f"osm-way-{OSM_SCHOOL_ROAD}-{closure}": RegulationSlot(
            True, hours_from=450, hours_to=510, days=weekday_bits(0, 1, 2, 3, 4),
            except_days=weekday_bits(5, 6) | HOLIDAY_BIT)},
        (1,))


async def test_osm_turn_restrictions_bind_the_turns_through_their_node(derived, derive_logs):
    """OSM の曲がりの禁止の関係は、経由の点へ向かう`from`の区間から、`no_*`は`to`の区間へ、`only_*`は`to`のどの区間でもない全部（折り返しを
    含む）へ出る曲がりに当たる（十字路の道はどれも交差点から外へ描くので、入る向きは道の形の逆）。時間帯は組で持つ。自転車を除く関係は
    作らず、経由の点を通らない道からの関係は作るが当たらない。"""
    hits = await derived.fetch(
        "SELECT h.regulation_id, h.osm_way_id, h.forward, h.exit_osm_way_id FROM edge_traffic_regulations h"
        f" WHERE h.regulation_id LIKE 'osm-restriction-%' AND h.place = '{RegulationPlace.TURN.value}'")
    made = {row["regulation_id"] for row in await derived.fetch(
        "SELECT regulation_id FROM traffic_regulations WHERE regulation_id LIKE 'osm-restriction-%'")}
    slots = await derived.fetch("SELECT * FROM traffic_regulation_slots WHERE regulation_id LIKE 'osm-restriction-%'")
    [counted] = [record.args for record in derive_logs if record.msg.startswith("OSM の曲がりの禁止")]

    assert (sorted(tuple(row) for row in hits), made, [(row["regulation_id"], RegulationSlot(
        **{k: v for k, v in dict(row).items() if k not in ("regulation_id", "slot")})) for row in slots], counted) == (
        sorted([("osm-restriction-9001", TURN_SOUTH, False, TURN_WEST),
                *(("osm-restriction-9002", TURN_EAST, False, exit_way) for exit_way in (TURN_SOUTH, TURN_NORTH, TURN_EAST)),
                ("osm-restriction-9005", TURN_NORTH, False, TURN_WEST),
                *(("osm-restriction-9006", TURN_WEST, False, exit_way) for exit_way in (TURN_SOUTH, TURN_WEST))]),
        {"osm-restriction-9001", "osm-restriction-9002", "osm-restriction-9004", "osm-restriction-9005",
         "osm-restriction-9006"},
        [("osm-restriction-9005", RegulationSlot(True, hours_from=420, hours_to=540, days=weekday_bits(0, 1, 2, 3, 4)))],
        (5, 1, 0))
