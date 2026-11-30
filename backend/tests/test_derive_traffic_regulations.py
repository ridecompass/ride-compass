"""交通規制の派生（`derive_traffic_regulations.derive`）が、規制を区間へ当てた値と、当て方の質の履歴。

見るのは、線に沿う区間（折れた線なら区間に沿う所。区間の途中だけの短い線も）と面の中の区間に当たり、規制を横切るだけの区間
（短い区間も）・長い線の端が少しはみ出しただけの隣の区間・離れた区間・道路網の外の道（歩道）の上の線が回り込んだ近くの道に当たらず、車道沿いの歩道（`footway=sidewalk`）や車道に沿う歩道橋の方が近い線は車道に当たること、上下線の片側に沿う線が反対側の上下線にも当たること、1つの区間に2つの
規制が当たれば両方を持つこと、普段は効かない通行止めの書き方を当てないこと、
規制の条件の組を畳まずに持つこと、履歴が前の行を残して都道府県・種類ごとの行を足すこと。

ここで見ないもの:
- 規制1件がいつ・誰に効くかの判断 → `test_traffic_regulation.py`
- 線を区間の並びへ写す手順の細部 → `test_map_matching.py`
"""

import pytest
import pytest_asyncio
import shapely
from shapely.geometry import LineString, Polygon

from app.batch import derive_topology, derive_traffic_regulations, derive_way_directions
from app.batch.ingest import SourceRecord
from app.domain.traffic_regulation import RegulationKind, RegulationSlot
from app.domain.tuning import REGULATION_EDGE_SHARE_ID
from app.infrastructure.source_models import ONE_WAY_KIND, REGULATION_KIND_CODES
from tests.source_ingest import ingest_records, stage_tuning, way_record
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
 BESIDE_SIDEWALK, BESIDE_FOOTBRIDGE) = range(1, 15)
#: 道`BESIDE_FOOTWAY`の南に平行に走る、道路網に入れない道（自転車の札の無い歩道）の id と、道からの間隔（緯度の差。約22m）。
FOOTWAY, FOOTWAY_GAP = 1200, 0.0002
#: 道`BESIDE_SIDEWALK`の南に平行に走る、車道沿いの歩道（`footway=sidewalk`）の id と、道からの間隔（緯度の差。約4m）。規制の線は
#: その間（`OFFSET`。約5m）より歩道寄りに引けないので、歩道の近く（約3m）に引く。
SIDEWALK, SIDEWALK_GAP, NEAR_SIDEWALK = 1300, 0.000036, 0.000027
#: 道`BESIDE_FOOTBRIDGE`の南に同じ間隔で平行に走る、車道に沿う歩道橋（`bridge=yes`の歩道）の id。
FOOTBRIDGE = 1400
#: 線が隣の区間へはみ出す長さ（経度の差。約5m）。
SPILL_OVER = 0.000055
#: 都道府県コード（配布の値）。
PREFECTURE = "13"
#: 区分 D の車両のコードの「その他」の位。
OTHER_VEHICLES_D = "100000000000000"
CARRIAGEWAY = {"highway": "primary", "oneway": "yes", "name": "上下線の道"}


def _road(way_id: int) -> tuple[tuple[float, float], tuple[float, float]]:
    """道`way_id`の両端。道どうしは道の長さより離して東西に並べる。上下線の反対側は、片側の北に逆向きに並べる。
    はみ出す先の道は、はみ出す元の道の東の端から東へ続ける。"""
    if way_id == SPILL_NEXT:
        (_, lat), (lon1, _) = _road(SPILL)
        return (lon1, lat), (lon1 + LENGTH, lat)
    if way_id == DIVIDED_OPPOSITE:
        (lon0, lat), (lon1, _) = _road(DIVIDED)
        return (lon1, lat + CARRIAGEWAY_GAP), (lon0, lat + CARRIAGEWAY_GAP)
    west = 139.70 + way_id * 0.01
    return (west, LAT), (west + (SHORT_LENGTH if way_id == SHORT_CROSSED else LENGTH), LAT)


def _regulation(key: str, shape, kind: RegulationKind = RegulationKind.PEDESTRIAN_ROAD, code: str | None = None,
                **attrs: str) -> SourceRecord:
    """規制1件（既定は歩行者用道路）。`code`は種類の代わりに共通規制種別コードで書くとき、`attrs`は配布の列のうち値を持つもの
    （ほかは空）。"""
    return SourceRecord(natural_key=key, geom_wkb=shapely.to_wkb(shape), attrs={
        "共通規制種別コード": code or next(c for c, known in REGULATION_KIND_CODES.items() if known is kind),
        "点・線・面コード": "3" if isinstance(shape, Polygon) else "2", "都道府県コード": PREFECTURE, **attrs})


def _along(way_id: int, start: float = 0.0, end: float = 1.0, beyond: float = 0.0) -> LineString:
    """道の南に沿う線。道の長さの`start`から`end`まで（西の端が0）で、東の端の先へ経度`beyond`だけ延ばす。"""
    (lon0, lat), (lon1, _) = _road(way_id)
    return LineString([(lon0 + (lon1 - lon0) * start, lat - OFFSET), (lon0 + (lon1 - lon0) * end + beyond, lat - OFFSET)])


def _south_of(way_id: int, gap: float) -> tuple[tuple[float, float], tuple[float, float]]:
    """道`way_id`の南に緯度の差`gap`だけ離れて、同じ長さで平行に走る線の両端。"""
    (lon0, lat), (lon1, _) = _road(way_id)
    return (lon0, lat - gap), (lon1, lat - gap)


def _footway() -> tuple[tuple[float, float], tuple[float, float]]:
    return _south_of(BESIDE_FOOTWAY, FOOTWAY_GAP)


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
#: 前の作り直しが書いた履歴の行。
PREVIOUS_RUN = (0, "01", RegulationKind.PEDESTRIAN_ROAD.value, 3, 1, 2.0, 4.0)


@pytest_asyncio.fixture(scope="module", loop_scope="module")
async def derived(derive_conn):
    """道を取り込んで区間と道の向きまで作り、規制を取り込んで段を流した状態の接続。"""
    ways = (ALONG, INSIDE, CROSSED, APART, SHORT_CROSSED, BENT, DIVIDED, DIVIDED_OPPOSITE, MIDDLE, SPILL, SPILL_NEXT, BESIDE_FOOTWAY,
            BESIDE_SIDEWALK, BESIDE_FOOTBRIDGE)
    await ingest_records("osm_way", [
        way_record(w, _road(w), [SPILL * 10 + 1 if w == SPILL_NEXT else w * 10, w * 10 + 1],
                   CARRIAGEWAY if w in (DIVIDED, DIVIDED_OPPOSITE) else None)
        for w in ways] + [way_record(FOOTWAY, _footway(), [FOOTWAY * 10, FOOTWAY * 10 + 1], {"highway": "footway"}),
                          way_record(SIDEWALK, _south_of(BESIDE_SIDEWALK, SIDEWALK_GAP), [SIDEWALK * 10, SIDEWALK * 10 + 1],
                                     {"highway": "footway", "footway": "sidewalk"}),
                          way_record(FOOTBRIDGE, _south_of(BESIDE_FOOTBRIDGE, SIDEWALK_GAP), [FOOTBRIDGE * 10, FOOTBRIDGE * 10 + 1],
                                     {"highway": "footway", "bridge": "yes"})],
        conn=derive_conn)
    await derive_topology.derive(derive_conn)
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
        # 道から離れた道には、通行止めの規制と、区間へ当てない種類（一方通行）の規制が並ぶ。
        _regulation("closed", _along(APART), RegulationKind.TRAFFIC_CLOSURE),
        _regulation("one_way", _along(APART), code=ONE_WAY_KIND),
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
    ], conn=derive_conn)
    await derive_conn.execute("INSERT INTO regulation_matching_runs VALUES ($1, $2, $3, $4, $5, $6, $7)", *PREVIOUS_RUN)
    await derive_traffic_regulations.derive(derive_conn, **stage_tuning("traffic_regulations"))
    return derive_conn


async def test_regulations_reach_edges_along_lines_and_inside_areas(derived):
    rows = await derived.fetch("SELECT osm_way_id, regulation_id FROM edge_traffic_regulations")

    assert sorted((row["osm_way_id"], row["regulation_id"]) for row in rows) == [
        (ALONG, "along"), (INSIDE, "around"), (INSIDE, "around_timed"), (APART, "closed"), (BENT, "bent"),
        (DIVIDED, "divided"), (DIVIDED_OPPOSITE, "divided"), (MIDDLE, "middle"), (SPILL, "spill"),
        (BESIDE_SIDEWALK, "near_sidewalk"), (BESIDE_FOOTBRIDGE, "near_footbridge")]


async def test_each_regulation_keeps_its_kind(derived):
    """規制は種類を持ち、読む側は種類ごとに材料の値を決める。区間へ当てない種類（一方通行）は入らない。"""
    kinds = {row["regulation_id"]: row["kind"] for row in await derived.fetch("SELECT regulation_id, kind FROM traffic_regulations")}

    assert (kinds["along"], kinds["closed"], "one_way" in kinds) == (
        RegulationKind.PEDESTRIAN_ROAD.value, RegulationKind.TRAFFIC_CLOSURE.value, False)


async def test_the_conditions_of_a_regulation_are_kept_as_its_slots(derived):
    """組を持たない規制は組の行を持たず、組を持つ規制は組の値をそのまま持つ。"""
    rows = await derived.fetch("SELECT * FROM traffic_regulation_slots WHERE regulation_id IN ('along', 'around', 'around_timed')")

    assert {row["regulation_id"]: RegulationSlot(**{k: v for k, v in dict(row).items() if k not in ("regulation_id", "slot")})
            for row in rows} == {
        "around": RegulationSlot(False),
        "around_timed": RegulationSlot(True, hours_from=8 * 60, hours_to=20 * 60),
    }


async def test_the_history_keeps_earlier_runs_and_counts_lines_that_reached_no_edge(derived):
    """線の規制を都道府県・種類ごとに数え、どの区間にも当たらなかった線（横切るだけ・道路網の外）を
    写せなかった線に数える。面の規制は数えない。"""
    rows = await derived.fetch(
        "SELECT revision, prefecture, kind, lines, unmatched_lines FROM regulation_matching_runs ORDER BY revision, kind")
    revision = await derived.fetchval("SELECT revision FROM derived_data_meta") + 1

    assert [tuple(row) for row in rows] == [
        PREVIOUS_RUN[:5],
        (revision, PREFECTURE, RegulationKind.PEDESTRIAN_ROAD.value, 8, 4),
        (revision, PREFECTURE, RegulationKind.TRAFFIC_CLOSURE.value, 4, 0),
    ]
