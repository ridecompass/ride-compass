"""区分の段（`batch/derive_classes.py`）が、車道に付く道（`attached_ways`）と頂点に集まる道の本数（`node_branches`）を作ること。

道は、歩道（道200）が車道（道100）の中ほどのノード2に取り付き、車道の終わりのノード3から別の車道（道300）が続く形。歩道の
先のノード4では、歩道が2本（道400・500）に分かれ、行き止まりの車道（道600）が突き当たる。

ここで見ないもの:
- 区分の条件の当て方と、車道に付く区分の条件が道のタグのほかを読むと断ること → `test_road_classes.py`
- 本数を読む段（交差点の数・交通規制）と道路網の配列 → それぞれの段のテストと`test_derive_stages.py`
"""

import pytest
import pytest_asyncio

from app.batch import derive_classes, derive_topology
from tests.road_class_fixture import classification, fact_is, road_classes
from tests.source_ingest import ingest_records, zigzag_way_record

pytestmark = pytest.mark.asyncio(loop_scope="module")

WAYS = {100: ([1, 2, 3], "residential"), 200: ([2, 4], "footway"), 300: ([3, 5], "residential"), 400: ([4, 6], "footway"),
        500: ([4, 7], "footway"), 600: ([8, 4], "residential")}
KIND = classification({"walk": [fact_is("highway", "footway")], "road": [fact_is("highway", "residential")]})


@pytest_asyncio.fixture(scope="module", loop_scope="module")
async def topology_conn(derive_conn):
    """道を取り込み、区間まで作った状態。区分の段はテストごとに流し直す（段は自分の表を空にしてから埋める）。"""
    await ingest_records("osm_way", [zigzag_way_record(way_id, nodes, {"highway": highway})
                                     for way_id, (nodes, highway) in WAYS.items()], conn=derive_conn)
    await derive_topology.derive(derive_conn)
    return derive_conn


@pytest.mark.parametrize(
    ("attached_classes", "attached", "branches"),
    [
        # 歩道は車道が通り抜けるノード2では数えないので、取り付く所は分かれ道にならない。車道の通り抜けないノード4
        # （車道の端は1つ）では数える。
        ({"kind": ["walk"]}, {200, 400, 500}, {1: 1, 2: 2, 3: 2, 4: 4, 5: 1, 6: 1, 7: 1, 8: 1}),
        # 車道に付く区分が無ければ、どの道も本数に数える。
        ({}, set(), {1: 1, 2: 3, 3: 2, 4: 4, 5: 1, 6: 1, 7: 1, 8: 1}),
    ],
)
async def test_ways_of_an_attached_class_are_counted_as_branches_only_where_no_other_way_passes(topology_conn, attached_classes, attached, branches):
    """車道に付く区分に当たる道は、車道に付かない道が通り抜ける頂点では本数に数えず、ほかの頂点では数える。本数は区間の端の数で、
    どの頂点も行を持つ。"""
    await derive_classes.derive(topology_conn, road_classes=road_classes({"kind": KIND}, attached_classes=attached_classes))

    rows = await topology_conn.fetch("SELECT osm_node_id, branch_count FROM node_branches")
    assert {r["osm_way_id"] for r in await topology_conn.fetch("SELECT osm_way_id FROM attached_ways")} == attached
    assert {r["osm_node_id"]: r["branch_count"] for r in rows} == branches
