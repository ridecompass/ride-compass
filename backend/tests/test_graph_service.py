"""`services/graph_service.py`——探索範囲を道路網全体の配列から切り出す入口。

ここで見ないもの:
- 切り出しそのもの（どの区間が範囲に入るか） → `test_road_network.py`
- 切り出した範囲で経路を探す → `test_route_generation_behavior.py`
- 断られたときに利用者へ出す理由 → `test_route_generator.py`
- 切り出した区間の材料と雨の観測から組む得点 → `test_route_generation_behavior.py`

切り出しはリポジトリを読まないので、リポジトリは何も持たない代役にする（読めば落ちる）。
道路網全体の配列は`east_west_network.network()`をそのまま渡し、コンテナのメモリ上限はcgroupのファイルの置き場を差し替えて与える。
"""

import pytest

from app.domain.errors import SearchAreaTooLargeError, SearchMemoryBusyError
from app.domain.region import BoundingBox
from app.domain.road_classes import current_road_classes
from app.infrastructure import container_memory
from app.services.graph_service import BYTES_PER_EDGE, RESERVED_BYTES, GraphService, SearchMemory
from tests.east_west_network import network

#: `east_west_network.network()`の西側の2本の道（35.00N・139.00〜139.02E）を覆う。
BBOX = BoundingBox(min_latitude=34.99, min_longitude=138.99, max_latitude=35.01, max_longitude=139.03)


@pytest.fixture
def road_network():
    """取込範囲全体の道路網は`east_west_network.network()`。"""
    return network()


async def test_the_range_is_cut_along_the_bbox_itself(road_network):
    """切り出しはbboxそのもの——同じz12タイル（138.955〜139.043E）の中でも、bboxの外の道20は取らない。
    タイル集合は迂回率の鍵としてz12で返る。"""
    narrow = BoundingBox(min_latitude=34.99, min_longitude=138.99, max_latitude=35.01, max_longitude=139.005)
    road, tile_set = await GraphService(SearchMemory(), road_network).get_search_slice(narrow, None, current_road_classes())

    assert road_network.edge_way_id[road.rows].tolist() == [10, 10]  # 道10の両向き
    assert tile_set and all(zoom == 12 for zoom, _x, _y in tile_set)


def _memory_limit(monkeypatch, tmp_path, content):
    """コンテナのメモリ上限（cgroupの`memory.max`）。Noneならファイルが無い環境（開発機）。"""
    path = tmp_path / "memory.max"
    if content is not None:
        path.write_text(content)
    monkeypatch.setattr(container_memory, "CGROUP_MEMORY_MAX", path)


async def test_a_range_too_large_for_the_memory_limit_is_refused(monkeypatch, tmp_path, road_network):
    """取り置きぶんしか無いメモリ上限では、どの範囲も組めない。"""
    _memory_limit(monkeypatch, tmp_path, str(RESERVED_BYTES))

    with pytest.raises(SearchAreaTooLargeError) as raised:
        await GraphService(SearchMemory(), road_network).get_search_slice(BBOX, None, current_road_classes())

    assert (raised.value.edges, raised.value.limit) == (3, 0)


async def test_generations_share_the_memory_by_the_size_of_their_ranges(monkeypatch, tmp_path, road_network):
    """生成に回せるメモリの半分を超える範囲（80〜100kmの都心）も、1件なら組める。ほかの生成が組んでいる間は
    合わせて収まらない範囲を混んでいるとして断り、その生成が返したらまた組める。"""
    _memory_limit(monkeypatch, tmp_path, str(RESERVED_BYTES + 5 * BYTES_PER_EDGE))
    memory = SearchMemory()
    first, second = GraphService(memory, road_network), GraphService(memory, road_network)

    road, _tiles = await first.get_search_slice(BBOX, None, current_road_classes())
    with pytest.raises(SearchMemoryBusyError) as raised:
        await second.get_search_slice(BBOX, None, current_road_classes())
    first.release_search_memory()

    assert road.edge_count == 3
    assert (raised.value.edges, raised.value.available) == (3, 2)
    assert (await second.get_search_slice(BBOX, None, current_road_classes()))[0].edge_count == 3


@pytest.mark.parametrize("content", ["max\n", None], ids=["上限なし", "cgroupの外"])
async def test_without_a_memory_limit_no_range_is_refused(monkeypatch, tmp_path, content, road_network):
    _memory_limit(monkeypatch, tmp_path, content)

    road, _tiles = await GraphService(SearchMemory(), road_network).get_search_slice(BBOX, None, current_road_classes())

    assert road.edge_count == 3
