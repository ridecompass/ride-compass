"""交通規制の派生（`derive_traffic_regulations.derive`）が、規制を区間へ当てた値と、当て方の質の履歴。

見るのは、線に沿う区間（折れた線なら区間に沿う所。区間の途中だけの短い線も）と面の中の区間に当たり、規制を横切るだけの区間
（短い区間も）・長い線の端が少しはみ出しただけの隣の区間・離れた区間・道路網の外の道（歩道）の上の線が回り込んだ近くの道に当たらず、車道沿いの歩道（`footway=sidewalk`）や車道に沿う歩道橋の方が近い線は車道に当たること、上下線の片側に沿う線が反対側の上下線にも当たること、1つの区間に2つの
規制が当たれば両方を持つこと、普段は効かない通行止めの書き方を当てないこと、
一方通行が走れる向きに沿って片向きに当たり（指定と禁止の書き分け・群馬の逆の読み方も）、上下線の反対側へは当たらないこと、
曲がる所の規制が交差点の入る区間から禁止の出る区間への曲がりに当たり、写せない形を理由ごとに数えること、
一時停止が規制地点の乗る道から交差点へ入る区間の、交差点へ向かう向きに当たり、道路網の外の道の方が近い一時停止・近くに交差点の
無い一時停止は写さず、写せない理由ごとに数えること、
点の規制が規制地点に一番近い区間に当たり（上下線の反対側にも）、道路網の外の道の方が近い点と離れた点は当たらないこと、
高架とその下のつながらない別の道へ重なって分かれた線は写さず、理由を数えること、
規制の条件の組を畳まずに持つこと、地図の参考の層が JARTIC の当たりを描く形（区間の線か、止まる区間の端の点）と組で読むこと、履歴が前の行を残して都道府県・種類ごとの行を足し、一方通行の向きを OSM と比べた数を持ち、
逆の多い都道府県を警告すること。

ここで見ないもの:
- 規制1件がいつ・誰に効くかの判断 → `test_traffic_regulation.py`
- 線を区間の並びへ写す手順の細部 → `test_map_matching.py`
- 交差点の手前の点の規制の読み方の細部 → `test_turn_regulation_matching.py`
"""

import logging
from logging.handlers import BufferingHandler

import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncSession
import shapely
from shapely.geometry import LineString, Point, Polygon

from app.batch import derive_nodes, derive_topology, derive_traffic_regulations, derive_way_directions
from app.batch.ingest import SourceRecord
from app.domain.region import BoundingBox
from app.infrastructure.road_graph_repository import RoadGraphRepository
from app.domain.traffic_regulation import HOLIDAY_BIT, RegulationKind, RegulationPlace, RegulationSlot, weekday_bits
from app.domain.tuning import REGULATION_EDGE_SHARE_ID
from tests.source_ingest import ingest_records, jartic_regulation, point_record, stage_tuning, way_record
from tests.tuning_fixture import TUNING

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
#: 上下線の2本の間隔（緯度の差。約10m）。
CARRIAGEWAY_GAP = 0.00009
(ALONG, INSIDE, CROSSED, APART, SHORT_CROSSED, BENT, DIVIDED, DIVIDED_OPPOSITE, MIDDLE, SPILL, SPILL_NEXT, BESIDE_FOOTWAY,
 BESIDE_SIDEWALK, BESIDE_FOOTBRIDGE, ONE_WAY_ALONG, ONE_WAY_AGAINST, REVERSED_PREFECTURE, SLOW, TIMED_ONE_WAYS) = range(1, 20)
#: 道`BESIDE_FOOTWAY`の南に平行に走る、道路網に入れない道（自転車の札の無い歩道）の id と、道からの間隔（緯度の差。約22m）。
FOOTWAY, FOOTWAY_GAP = 1200, 0.0002
#: 道`BESIDE_SIDEWALK`の南に平行に走る、車道沿いの歩道（`footway=sidewalk`）の id と、道からの間隔（緯度の差。約4m）。規制の線は
#: その間（`OFFSET`。約5m）より歩道寄りに引けないので、歩道の近く（約3m）に引く。
SIDEWALK, SIDEWALK_GAP, NEAR_SIDEWALK = 1300, 0.000036, 0.000027
#: 道`BESIDE_FOOTBRIDGE`の南に同じ間隔で平行に走る、車道に沿う歩道橋（`bridge=yes`の歩道）の id。
FOOTBRIDGE = 1400
#: 地面の道と、その東の端で南へ折れる道と、地面の道の東の半分の真上（北へ約6m）から東へ道の長さの2倍先まで続く、つながらない
#: 別の道の高架。
STACK_GROUND, STACK_SOUTH, STACK_BRIDGE, STACK_GAP = 24, 36, 35, 0.000054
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
#: 交差点から南へ約15m（規制地点）の緯度の差と、西へ約15mの経度の差。
SIGN_SOUTH, EXIT_WEST = 0.000135, 0.000166


def _turn_arm(way_id: int) -> tuple[tuple[float, float], tuple[float, float]]:
    """十字路の道`way_id`の両端（交差点から外へ）。"""
    dx, dy = {TURN_SOUTH: (0, -1), TURN_NORTH: (0, 1), TURN_EAST: (1, 0), TURN_WEST: (-1, 0)}[way_id]
    return JUNCTION, (JUNCTION[0] + dx * LENGTH, JUNCTION[1] + dy * LENGTH)


def _coordinates(*points: tuple[float, float]) -> str:
    return ";".join(f"{lon} {lat}" for lon, lat in points)


def _turn(key: str, *exits: tuple[float, float]) -> SourceRecord:
    """十字路の南の道の上の、北へ進む指定方向外進行禁止。`exits`は指定する方向の点。"""
    lon, lat = JUNCTION
    return _regulation(key, Point(lon, lat - SIGN_SOUTH), RegulationKind.TURN_PROHIBITION,
                       **{"指定する方向(座標)": _coordinates(*exits)})


def _road(way_id: int) -> tuple[tuple[float, float], tuple[float, float]]:
    """道`way_id`の両端。道どうしは道の長さより離して東西に並べる。上下線の反対側は、片側の北に逆向きに並べる。
    はみ出す先の道は、はみ出す元の道の東の端から東へ続ける。"""
    if way_id == SPILL_NEXT:
        (_, lat), (lon1, _) = _road(SPILL)
        return (lon1, lat), (lon1 + LENGTH, lat)
    if way_id == STACK_BRIDGE:
        (lon0, lat), _ = _road(STACK_GROUND)
        return (lon0 + LENGTH / 2, lat + STACK_GAP), (lon0 + 3 * LENGTH, lat + STACK_GAP)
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


def _middle(way_id: int) -> tuple[float, float]:
    """道`way_id`の真ん中。"""
    (lon0, lat), (lon1, _) = _road(way_id)
    return (lon0 + lon1) / 2, lat



def _along(way_id: int, start: float = 0.0, end: float = 1.0, beyond: float = 0.0) -> LineString:
    """道の南に沿う線。道の長さの`start`から`end`まで（西の端が0）で、東の端の先へ経度`beyond`だけ延ばす。"""
    (lon0, lat), (lon1, _) = _road(way_id)
    return LineString([(lon0 + (lon1 - lon0) * start, lat - OFFSET), (lon0 + (lon1 - lon0) * end + beyond, lat - OFFSET)])


def _south_of(way_id: int, gap: float) -> tuple[tuple[float, float], tuple[float, float]]:
    """道`way_id`の南に緯度の差`gap`だけ離れて、同じ長さで平行に走る線の両端。"""
    (lon0, lat), (lon1, _) = _road(way_id)
    return (lon0, lat - gap), (lon1, lat - gap)


def _beside(way_id: int, at: float) -> Point:
    """道の南に`OFFSET`だけ離れた点。道の長さの`at`の所（西の端が0）。"""
    (lon0, lat), (lon1, _) = _road(way_id)
    return Point(lon0 + (lon1 - lon0) * at, lat - OFFSET)


def _footway() -> tuple[tuple[float, float], tuple[float, float]]:
    return _south_of(BESIDE_FOOTWAY, FOOTWAY_GAP)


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


#: どの道からも遠い線（道路網の外）。
OUTSIDE = LineString([(139.0, 35.0), (139.001, 35.0)])
#: 当たりの行のうち、JARTIC の規制の行だけを選ぶ条件。
_JARTIC = " AND regulation_id IN (SELECT regulation_id FROM traffic_regulations WHERE source = 'jartic')"
#: OSM のタグから規制を作る道。私道・平日の朝だけの通行止め（本番の書き方）・読めない時間帯つきの通行止め・一時停止の点を持つ道と、
#: 自転車を許す車両通行止め（規制を作らない）。
OSM_PRIVATE, OSM_SCHOOL_ROAD, OSM_UNREADABLE, OSM_STOP_WAY, OSM_BICYCLE_OPEN = 20, 21, 22, 23, 26
OSM_WAY_TAGS = {OSM_PRIVATE: {"highway": "residential", "access": "private"},
                OSM_BICYCLE_OPEN: {"highway": "residential", "vehicle": "no", "bicycle": "yes"},
                OSM_SCHOOL_ROAD: {"highway": "residential", "access:conditional": "no @ (Mo-Fr 07:30-08:30; Sa,Su,PH off)"},
                OSM_UNREADABLE: {"highway": "residential", "access:conditional": "no @ (sunrise-sunset)"},
                OSM_STOP_WAY: {"highway": "residential"}}
#: 道`OSM_STOP_WAY`の途中の、道の形の逆向きに通る車への一時停止の点と、道の東の端（区間の端）の一時停止の点。
OSM_STOP_NODE, OSM_STOP_AT_END = OSM_STOP_WAY * 100 + 5, OSM_STOP_WAY * 10 + 1
#: 前の作り直しが書いた履歴の行。
PREVIOUS_RUN = (0, "01", RegulationKind.PEDESTRIAN_ROAD.value, 3, 1, 2.0, 4.0)
PREVIOUS_COUNT = (0, "01", RegulationKind.ONE_WAY.value, "osm_same_ways", 5)


@pytest_asyncio.fixture(scope="module", loop_scope="module")
async def derive_logs():
    """段が出したログ（モジュールで1回だけ流す段の分を、テストをまたいで読む）。"""
    handler = BufferingHandler(capacity=1000)
    logger = derive_traffic_regulations.logger
    level = logger.level
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)
    yield handler.buffer
    logger.setLevel(level)
    logger.removeHandler(handler)


@pytest_asyncio.fixture(scope="module", loop_scope="module")
async def derived(derive_conn, derive_logs):
    """道を取り込んで区間と道の向きまで作り、規制を取り込んで段を流した状態の接続。"""
    ways = (ALONG, INSIDE, CROSSED, APART, SHORT_CROSSED, BENT, DIVIDED, DIVIDED_OPPOSITE, MIDDLE, SPILL, SPILL_NEXT, BESIDE_FOOTWAY,
            BESIDE_SIDEWALK, BESIDE_FOOTBRIDGE, ONE_WAY_ALONG, ONE_WAY_AGAINST, REVERSED_PREFECTURE, SLOW, TIMED_ONE_WAYS)
    await ingest_records("osm_way", [
        way_record(w, _road(w), [SPILL * 10 + 1 if w == SPILL_NEXT else w * 10, w * 10 + 1],
                   CARRIAGEWAY if w in (DIVIDED, DIVIDED_OPPOSITE) else OSM_ONE_WAY if w in (ONE_WAY_ALONG, ONE_WAY_AGAINST)
                   else None)
        for w in ways] + [way_record(FOOTWAY, _footway(), [FOOTWAY * 10, FOOTWAY * 10 + 1], {"highway": "footway"}),
                          way_record(SIDEWALK, _south_of(BESIDE_SIDEWALK, SIDEWALK_GAP), [SIDEWALK * 10, SIDEWALK * 10 + 1],
                                     {"highway": "footway", "footway": "sidewalk"}),
                          way_record(FOOTBRIDGE, _south_of(BESIDE_FOOTBRIDGE, SIDEWALK_GAP), [FOOTBRIDGE * 10, FOOTBRIDGE * 10 + 1],
                                     {"highway": "footway", "bridge": "yes"}),
                          way_record(STACK_GROUND, _road(STACK_GROUND), [STACK_GROUND * 10, STACK_GROUND * 10 + 1],
                                     {"highway": "primary", "name": "下の道"}),
                          way_record(STACK_SOUTH, _road(STACK_SOUTH), [STACK_GROUND * 10 + 1, STACK_SOUTH * 10 + 1],
                                     {"highway": "residential"}),
                          way_record(STACK_BRIDGE, _road(STACK_BRIDGE), [STACK_BRIDGE * 10, STACK_BRIDGE * 10 + 1],
                                     {"highway": "primary", "name": "高架の道", "bridge": "yes", "layer": "1"})]
        + [way_record(w, _turn_arm(w), [JUNCTION_NODE, JUNCTION_NODE + w]) for w in (TURN_SOUTH, TURN_NORTH, TURN_EAST, TURN_WEST)]
        + [way_record(w, _road(w), [w * 10, w * 10 + 1], tags) for w, tags in OSM_WAY_TAGS.items() if w != OSM_STOP_WAY]
        + [way_record(OSM_STOP_WAY, [_road(OSM_STOP_WAY)[0], _middle(OSM_STOP_WAY), _road(OSM_STOP_WAY)[1]],
                      [OSM_STOP_WAY * 10, OSM_STOP_NODE, OSM_STOP_AT_END], OSM_WAY_TAGS[OSM_STOP_WAY])],
        conn=derive_conn)
    await ingest_records("osm_node", [
        point_record(OSM_STOP_NODE, *_middle(OSM_STOP_WAY), {"highway": "stop", "direction": "backward"}),
        point_record(OSM_STOP_AT_END, *_road(OSM_STOP_WAY)[1], {"highway": "stop"})], conn=derive_conn)
    await derive_topology.derive(derive_conn)
    await derive_nodes.derive(derive_conn, **stage_tuning("nodes"))
    await derive_way_directions.derive(derive_conn, **stage_tuning("directions"))
    await ingest_records("jartic_regulation", [
        # 対象の車両が無い規制は、自転車も対象。
        _regulation("along", _along(ALONG)),
        # 面の中の区間には、自動車だけの通行止め（「その他」の車両を除く）と、時間帯の自転車も対象の規制が当たり、
        # 「その他」の車両を除くだけの通行止めは当たらない。
        _regulation("around", _around(INSIDE), RegulationKind.TRAFFIC_CLOSURE,
                    **{"対象車両コード1_A": "10", "除外車両コード1_D": OTHER_VEHICLES_D}),
        _regulation("around_timed", _around(INSIDE), **{"規制時間1_開始": "800", "規制時間1_終了": "2000"}),
        _regulation("around_disaster", _around(INSIDE), RegulationKind.TRAFFIC_CLOSURE, **{"除外車両コード1_D": OTHER_VEHICLES_D}),
        _regulation("across", _across(CROSSED)),
        _regulation("short_across", _across(SHORT_CROSSED)),
        # 歩行者用道路は、「その他」の車両を除くだけでも当たる。
        _regulation("bent", _bent(BENT), **{"除外車両コード1_D": OTHER_VEHICLES_D}),
        # 道から離れた道には、通行止めの規制と、走れる向きを書かない一方通行の規制が並ぶ。
        _regulation("closed", _along(APART), RegulationKind.TRAFFIC_CLOSURE),
        _regulation("one_way", _along(APART), RegulationKind.ONE_WAY),
        # 線はどれも西から東へ引く。OSM の向き（東へ）と同じ向き・逆の向き・群馬の書き方の一方通行。
        _regulation("one_way_along", _along(ONE_WAY_ALONG), RegulationKind.ONE_WAY, **TRAVEL_ALONG),
        _regulation("one_way_against", _along(ONE_WAY_AGAINST), RegulationKind.ONE_WAY,
                    **{**TRAVEL_AGAINST, "都道府県コード": OTHER_PREFECTURE}),
        _regulation("one_way_reversed", _along(REVERSED_PREFECTURE), RegulationKind.ONE_WAY,
                    **{**TRAVEL_ALONG, "都道府県コード": REVERSED}),
        # 上下線の片側（東へ走る側）に沿う、東へ走れる一方通行。
        _regulation("divided_one_way", _along(DIVIDED), RegulationKind.ONE_WAY, **TRAVEL_ALONG),
        _regulation("divided", _along(DIVIDED), RegulationKind.TRAFFIC_CLOSURE),
        # 区間の長さの割合には届かないが、線の全部が区間の途中に乗る短い規制。
        _regulation("middle", _along(MIDDLE, 0.4, 0.4 + TUNING[REGULATION_EDGE_SHARE_ID] * 0.4)),
        _regulation("spill", _along(SPILL, beyond=SPILL_OVER)),
        # 歩道の上の歩行者用道路。照合の探す半径の中に道路網の道があっても、そこへは写さない。
        _regulation("on_footway", LineString(_footway())),
        # 車道沿いの歩道の近くに引かれた通行止め。歩道は車道の一部なので、車道に当たる。
        _regulation("near_sidewalk", LineString(_south_of(BESIDE_SIDEWALK, NEAR_SIDEWALK)), RegulationKind.TRAFFIC_CLOSURE),
        # 車道に沿う歩道橋の近くに引かれた通行止め。歩道橋は地上の別の道ではないので、車道に当たる。
        _regulation("near_footbridge", LineString(_south_of(BESIDE_FOOTBRIDGE, NEAR_SIDEWALK)), RegulationKind.TRAFFIC_CLOSURE),
        _regulation("outside", OUTSIDE),
        # 地面の道と、その真上を並走する別の道の高架へ分かれて写る線。どちらの段の規制か決まらないので写さない。
        _regulation("stacked", _stacked()),
        # 十字路の左折のみと、指定する方向の点がどの道の上にも無い北西にある（写せない）規制。
        _turn("turn_left_only", (JUNCTION[0] - EXIT_WEST, JUNCTION[1])),
        _turn("turn_nowhere", (JUNCTION[0] - 2 * EXIT_WEST, JUNCTION[1] + 4 * OFFSET)),
        # 十字路の一時停止。南の道の上の点、東の道の脇の点、北の道の交差点から遠い所の点（近くに交差点が無い）、歩道の上の点。
        _regulation("stop_south", Point(JUNCTION[0], JUNCTION[1] - SIGN_SOUTH), RegulationKind.STOP),
        _regulation("stop_beside", Point(JUNCTION[0] + EXIT_WEST, JUNCTION[1] - OFFSET), RegulationKind.STOP),
        _regulation("stop_far", Point(JUNCTION[0], JUNCTION[1] + LENGTH * 0.9), RegulationKind.STOP),
        _regulation("stop_on_footway", Point(_footway()[0][0] + LENGTH / 2, _footway()[0][1]), RegulationKind.STOP),
        # 上下線の片側の近くの踏切の点。
        _regulation("crossing_point", _beside(DIVIDED, 0.5), RegulationKind.RAILWAY_CROSSING_CLOSURE),
        # 歩道の上の踏切の点。探す半径の中に道路網の道があっても、そこへは当てない。
        _regulation("point_on_footway", Point(_footway()[0][0] + LENGTH / 2, _footway()[0][1]),
                    RegulationKind.RAILWAY_CROSSING_CLOSURE),
        _regulation("point_outside", Point(OUTSIDE.coords[0]), RegulationKind.RAILWAY_CROSSING_CLOSURE),
        _regulation("slow", _along(SLOW), RegulationKind.SLOW_PLACE),
        # 同じ道の逆の向きに当たる、時間帯のある一方通行。東へ走れる昼の規制と、西へ走れる朝の規制は8:00〜9:00に重なり、
        # 西へ走れる夜の規制は昼と重ならない。
        _regulation("timed_east", _along(TIMED_ONE_WAYS), RegulationKind.ONE_WAY,
                    **{**TRAVEL_ALONG, "規制時間1_開始": "800", "規制時間1_終了": "2000"}),
        _regulation("timed_west_morning", _along(TIMED_ONE_WAYS), RegulationKind.ONE_WAY,
                    **{**TRAVEL_AGAINST, "規制時間1_開始": "700", "規制時間1_終了": "900"}),
        _regulation("timed_west_night", _along(TIMED_ONE_WAYS), RegulationKind.ONE_WAY,
                    **{**TRAVEL_AGAINST, "規制時間1_開始": "2000", "規制時間1_終了": "2300"}),
    ], conn=derive_conn)
    await derive_conn.execute("INSERT INTO regulation_matching_runs VALUES ($1, $2, $3, $4, $5, $6, $7)", *PREVIOUS_RUN)
    await derive_conn.execute("INSERT INTO regulation_matching_counts VALUES ($1, $2, $3, $4, $5)", *PREVIOUS_COUNT)
    await derive_traffic_regulations.derive(derive_conn, **stage_tuning("traffic_regulations"))
    return derive_conn


async def test_regulations_reach_edges_along_lines_and_inside_areas(derived):
    """向きを持たない規制は両向きに効き（`forward`が無い）、一方通行は走れる向きの逆にだけ効く（`forward`が真なら道の形の向き。線はどれも道の形の向きに引く）。
    上下線の片側に沿う一方通行は、反対の車線へは当たらない。"""
    rows = await derived.fetch(
        f"SELECT osm_way_id, regulation_id, forward FROM edge_traffic_regulations WHERE place = '{RegulationPlace.EDGE.value}'{_JARTIC}")

    assert sorted(tuple(row) for row in rows) == sorted([
        (ALONG, "along", None), (INSIDE, "around", None), (INSIDE, "around_timed", None), (APART, "closed", None),
        (BENT, "bent", None), (DIVIDED, "divided", None), (DIVIDED, "divided_one_way", False),
        (DIVIDED_OPPOSITE, "divided", None), (MIDDLE, "middle", None), (SPILL, "spill", None),
        (BESIDE_SIDEWALK, "near_sidewalk", None), (BESIDE_FOOTBRIDGE, "near_footbridge", None),
        (ONE_WAY_ALONG, "one_way_along", False), (ONE_WAY_AGAINST, "one_way_against", True),
        (REVERSED_PREFECTURE, "one_way_reversed", True), (DIVIDED, "crossing_point", None),
        (DIVIDED_OPPOSITE, "crossing_point", None), (SLOW, "slow", None), (TIMED_ONE_WAYS, "timed_east", False),
        (TIMED_ONE_WAYS, "timed_west_morning", True), (TIMED_ONE_WAYS, "timed_west_night", True)])


async def test_a_turn_regulation_reaches_turns_from_the_entry_into_the_prohibited_exits(derived):
    """左折のみの規制は、南の道を交差点へ向かって（道の形の逆に）通って、北と東の道へ出る曲がりに当たる。"""
    rows = await derived.fetch(
        "SELECT osm_way_id, regulation_id, forward, exit_osm_way_id FROM edge_traffic_regulations"
        f" WHERE place = '{RegulationPlace.TURN.value}'{_JARTIC}")

    assert sorted(tuple(row) for row in rows) == [
        (TURN_SOUTH, "turn_left_only", False, TURN_NORTH), (TURN_SOUTH, "turn_left_only", False, TURN_EAST)]


async def test_a_stop_sign_reaches_the_entry_toward_the_junction_on_its_road(derived):
    """一時停止は、規制地点の乗る道から交差点へ入る区間の、交差点へ向かう向き（十字路の道はどれも交差点から外へ描くので、道の形の逆）
    にだけ当たる。道路網の外の道（歩道）の上の点は、近くの道路網の区間へ寄せない。"""
    rows = await derived.fetch(
        "SELECT osm_way_id, regulation_id, forward, exit_osm_way_id FROM edge_traffic_regulations"
        f" WHERE place = '{RegulationPlace.EDGE_END.value}'{_JARTIC}")

    assert sorted(tuple(row) for row in rows) == [
        (TURN_SOUTH, "stop_south", False, None), (TURN_EAST, "stop_beside", False, None)]


async def test_each_regulation_keeps_its_kind_and_shape(derived):
    """規制は種類と配布の形を持ち、読む側は種類ごとに材料の値を決める。当たりの行も規制の種類を持つ。"""
    regulations = {row["regulation_id"]: (row["kind"], row["shape"])
                   for row in await derived.fetch("SELECT regulation_id, kind, shape FROM traffic_regulations")}
    hit_kinds = {row["regulation_id"]: row["kind"] for row in await derived.fetch(
        "SELECT regulation_id, kind FROM edge_traffic_regulations WHERE regulation_id IN ('closed', 'one_way_along')")}
    places = {row["place"] for row in await derived.fetch("SELECT DISTINCT place FROM edge_traffic_regulations")}

    assert ([regulations[key] for key in ("along", "around", "closed", "one_way", "turn_left_only", "crossing_point")],
            hit_kinds, places) == (
        [(RegulationKind.PEDESTRIAN_ROAD.value, "line"), (RegulationKind.TRAFFIC_CLOSURE.value, "area"),
         (RegulationKind.TRAFFIC_CLOSURE.value, "line"), (RegulationKind.ONE_WAY.value, "line"),
         (RegulationKind.TURN_PROHIBITION.value, "point"), (RegulationKind.RAILWAY_CROSSING_CLOSURE.value, "point")],
        {"closed": RegulationKind.TRAFFIC_CLOSURE.value, "one_way_along": RegulationKind.ONE_WAY.value},
        {RegulationPlace.EDGE.value, RegulationPlace.TURN.value, RegulationPlace.EDGE_END.value})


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
    通って着く区間の端（十字路の道は交差点から外へ描くので、交差点の点）で描き、押したときの文のために条件の組も、地図が道の太さの外へ
    ずらすために区間の道の種別も読む。"""
    # 段を流した表をファイルのテストで分け合うので、後で全行を消す`road_graph_session`は使わない。
    async with AsyncSession(road_graph_engine) as session:
        hits, slots = await RoadGraphRepository(session).get_reference_regulations(BoundingBox(
            min_latitude=LAT - 0.05, min_longitude=139.0, max_latitude=LAT + 0.05, max_longitude=141.0))
    shapes = {(hit.regulation_id, hit.osm_way_id): (hit.place, hit.forward, shapely.from_wkb(hit.shape), hit.highway) for hit in hits}

    assert ([key for key in shapes if key[0].startswith("osm-")], shapes[("along", ALONG)], shapes[("stop_south", TURN_SOUTH)],
            slots["around_timed"]) == (
        [], (RegulationPlace.EDGE, None, LineString(_road(ALONG)), "cycleway"),
        (RegulationPlace.EDGE_END, False, Point(JUNCTION), "cycleway"),
        [RegulationSlot(True, hours_from=8 * 60, hours_to=20 * 60)])


async def test_the_history_keeps_earlier_runs_and_counts_regulations_that_reached_no_edge(derived, derive_logs):
    """規制を都道府県・種類ごとに数え、どの区間にも当たらなかった規制（横切るだけ・道路網の外・走れる向きの読めない
    一方通行・歩道の方が近い点・曲がる所の読めない規制・高架と下の道へ分かれた線）を写せなかった規制に数え、曲がる所の規制と線の規制は
    写せなかった理由ごとにも数える。
    一方通行は、物理で両方向の道で OSM と同じ向き・逆の向きの数を持ち、逆の方が多い
    都道府県を警告する（配布の向きの読み違いに気づく手がかり）。"""
    runs = await derived.fetch(
        "SELECT revision, prefecture, kind, regulations, unmatched FROM regulation_matching_runs ORDER BY revision, prefecture, kind")
    counts = await derived.fetch(
        "SELECT revision, prefecture, kind, measure, count FROM regulation_matching_counts"
        " ORDER BY revision, prefecture, kind, measure")
    revision = await derived.fetchval("SELECT revision FROM derived_data_meta") + 1
    warnings = [record.getMessage() for record in derive_logs if record.levelno == logging.WARNING]
    one_way, turn, stop = RegulationKind.ONE_WAY.value, RegulationKind.TURN_PROHIBITION.value, RegulationKind.STOP.value

    assert ([tuple(row) for row in runs], [tuple(row) for row in counts], len(warnings), OTHER_PREFECTURE in warnings[0],
            PREFECTURE in warnings[0]) == ([
        PREVIOUS_RUN[:5],
        (revision, REVERSED, one_way, 1, 0),
        (revision, PREFECTURE, one_way, 6, 1),
        (revision, PREFECTURE, RegulationKind.PEDESTRIAN_ROAD.value, 10, 5),
        (revision, PREFECTURE, RegulationKind.RAILWAY_CROSSING_CLOSURE.value, 3, 2),
        (revision, PREFECTURE, RegulationKind.SLOW_PLACE.value, 1, 0),
        (revision, PREFECTURE, stop, 4, 2),
        (revision, PREFECTURE, RegulationKind.TRAFFIC_CLOSURE.value, 5, 0),
        (revision, PREFECTURE, turn, 2, 1),
        (revision, OTHER_PREFECTURE, one_way, 1, 0),
    ], [
        PREVIOUS_COUNT,
        (revision, REVERSED, one_way, "osm_opposite_ways", 0), (revision, REVERSED, one_way, "osm_same_ways", 0),
        (revision, REVERSED, one_way, "stacked_apart", 0),
        (revision, PREFECTURE, one_way, "osm_opposite_ways", 0), (revision, PREFECTURE, one_way, "osm_same_ways", 1),
        (revision, PREFECTURE, one_way, "stacked_apart", 0),
        (revision, PREFECTURE, RegulationKind.PEDESTRIAN_ROAD.value, "stacked_apart", 1),
        (revision, PREFECTURE, RegulationKind.RAILWAY_CROSSING_CLOSURE.value, "stacked_apart", 0),
        (revision, PREFECTURE, RegulationKind.SLOW_PLACE.value, "stacked_apart", 0),
        (revision, PREFECTURE, stop, "no_approach", 0), (revision, PREFECTURE, stop, "no_edge", 1),
        (revision, PREFECTURE, stop, "no_junction", 1),
        (revision, PREFECTURE, RegulationKind.TRAFFIC_CLOSURE.value, "stacked_apart", 0),
        (revision, PREFECTURE, turn, "exits_off_arms", 1), (revision, PREFECTURE, turn, "no_allowed_exit", 0),
        (revision, PREFECTURE, turn, "no_approach", 0), (revision, PREFECTURE, turn, "no_edge", 0),
        (revision, PREFECTURE, turn, "no_junction", 0), (revision, PREFECTURE, turn, "no_prohibited_exit", 0),
        (revision, OTHER_PREFECTURE, one_way, "osm_opposite_ways", 1), (revision, OTHER_PREFECTURE, one_way, "osm_same_ways", 0),
        (revision, OTHER_PREFECTURE, one_way, "stacked_apart", 0),
    ], 2, True, False)


async def test_a_segment_closed_both_ways_at_one_moment_is_warned(derived, derive_logs):
    """同じ区間の逆の向きに当たった一方通行の組がどちらも効く時刻には、自転車は区間を両向きとも辿れない（配布の時間帯の読み違いに
    気づく手がかり）。時間帯の重ならない組は数えない。"""
    closed = [record.args for record in derive_logs
              if record.levelno == logging.WARNING and record.msg.startswith("同じ時刻に両向きとも")]

    assert closed == [(1, 1)]


async def test_osm_tags_become_regulations_on_the_edges_they_bind(derived, derive_logs):
    """OSM の通行止め（時間帯つきは組に読み替える）・一方通行（物理で片向きの上下線を除く）・区間の途中の一時停止の点は、出どころ
    OSM の規制として区間へ当たる。一時停止は点の`direction`の向きに通って着く区間の終わりに当たり、区間の端に乗る点は、どちらの
    区間の終わりか決まらないので当てずに数える。読めない時間帯つきの値は規制にせず数える。"""
    hits = await derived.fetch(
        "SELECT h.osm_way_id, h.regulation_id, h.place, h.forward FROM edge_traffic_regulations h"
        " JOIN traffic_regulations r USING (regulation_id) WHERE r.source = 'osm'")
    slots = await derived.fetch(
        "SELECT s.* FROM traffic_regulation_slots s JOIN traffic_regulations r USING (regulation_id) WHERE r.source = 'osm'")
    [counted] = [record.args for record in derive_logs if record.msg.startswith("OSM の交通規制")]
    closure, one_way, edge = RegulationKind.TRAFFIC_CLOSURE.value, RegulationKind.ONE_WAY.value, RegulationPlace.EDGE.value

    assert (sorted(tuple(row) for row in hits), {row["regulation_id"]: RegulationSlot(
        **{k: v for k, v in dict(row).items() if k not in ("regulation_id", "slot")}) for row in slots}, counted[1:]) == (sorted([
            (OSM_PRIVATE, f"osm-way-{OSM_PRIVATE}-{closure}", edge, None),
            (OSM_SCHOOL_ROAD, f"osm-way-{OSM_SCHOOL_ROAD}-{closure}", edge, None),
            (ONE_WAY_ALONG, f"osm-way-{ONE_WAY_ALONG}-{one_way}", edge, False),
            (ONE_WAY_AGAINST, f"osm-way-{ONE_WAY_AGAINST}-{one_way}", edge, False),
            (OSM_STOP_WAY, f"osm-node-{OSM_STOP_NODE}-stop", RegulationPlace.EDGE_END.value, False)]),
        {f"osm-way-{OSM_SCHOOL_ROAD}-{closure}": RegulationSlot(
            True, hours_from=450, hours_to=510, days=weekday_bits(0, 1, 2, 3, 4),
            except_days=weekday_bits(5, 6) | HOLIDAY_BIT)},
        (1, 1))
