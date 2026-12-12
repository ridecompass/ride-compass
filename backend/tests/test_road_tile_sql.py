"""路面タイルと道の名前（`infrastructure/road_tile_sql.py`の`ROAD_SURFACE_TILE_MVT_SQL`・`WAY_NAMES_SQL`。
`infrastructure/road_graph_repository.py: RoadGraphRepository`から流す）が返すもの。道は取込の入口（`tests/source_ingest.py`）から
入れ（タイルを焼く取込範囲と、道の名前の元）、本物のSQLを流す。

確かめるのは、路面タイルが渡したフィーチャーを地図の線の層の値で焼くこと（鍵は焼かない。どのズームも値が同じでつながる道をつなぎ、
点はつながない）と、地図のレンズのタイルが同じ焼き方で道ごとの材料を数で載せることと、道の名前を道の番号で引くこと。

ここで見ないもの:
- どのフィーチャーを焼くか・押した所に近い道 → `test_map_features.py`
- 材料の式が実在の列だけを読むこと → `test_material_values.py`（全部の読み出しの経路を流す）
- 地図の線の層の値の求め方 → `test_feature_materials.py`
- HTTPの受け渡し・距離の範囲 → `test_region_routes.py`。DB障害の倒し方 → `test_region_service.py`
"""

import time

import mapbox_vector_tile
import pytest
import shapely

from app.domain.region import ROAD_SURFACE_TILE_MIN_ZOOM, ROAD_TILE_MAX_ZOOM, tile_bounds_lonlat, tile_position
from app.domain.road_features import ONE_WAY_ALONG, ONE_WAY_PROPERTY
from app.infrastructure.vector_tile import LENS_LAYER_NAME, ROAD_SURFACE_LAYER_NAME
from tests.source_ingest import WAY_ORIGIN, WAY_STEP, ingest_records, parallel_way_record

pytestmark = pytest.mark.asyncio(loop_scope="module")

#: 道1と道2（東西に引いた、交わらない2本）の間のあたり。
LON = WAY_ORIGIN[0] + WAY_STEP / 2
LAT = WAY_ORIGIN[1] + WAY_STEP * 1.5
#: 焼き方を確かめないテストのズーム。
Z = 13


def _line(way_id: int) -> shapely.LineString:
    """`parallel_way_record`の道の形。"""
    lat = WAY_ORIGIN[1] + WAY_STEP * way_id
    return shapely.LineString([(WAY_ORIGIN[0], lat), (WAY_ORIGIN[0] + WAY_STEP, lat)])


async def _ingest_two_ways() -> None:
    await ingest_records("osm_way", [parallel_way_record(1, {"name": "一番通り"}), parallel_way_record(2)])


async def _tile(road_graph_repository, z: int, shapes: list[shapely.Geometry],
                layer_values: dict[str, dict[str, str | float]],
                layer_name: str = ROAD_SURFACE_LAYER_NAME) -> list[tuple[str, dict]]:
    """`shapes`を鍵`"1"`・`"2"`…で焼いたタイルの、地物ごとの形の種類とプロパティ。"""
    x, y = (int(v) for v in tile_position(LON, LAT, z))
    keys = [str(i) for i in range(1, len(shapes) + 1)]
    tile = await road_graph_repository.get_road_feature_tile_mvt(
        layer_name, z, x, y, tile_bounds_lonlat(z, x, y), keys, [shapely.to_wkb(shape) for shape in shapes], layer_values)
    return [(feature["geometry"]["type"], feature["properties"])
            for feature in mapbox_vector_tile.decode(tile)[layer_name]["features"]]


async def test_the_tile_has_each_roads_layer_values_without_its_key(road_graph_repository):
    """地図は道の線の層と道路タブの段をタイルの値で塗る。値の無い道は層の値を持たない。鍵は値を結ぶのに使うだけで焼かない（地図に
    読み手が無く、タイルを重くする）。"""
    await _ingest_two_ways()

    tile = await _tile(road_graph_repository, Z, [_line(1), _line(2)], {"1": {"layer_a": "class_a", "layer_b": "-"}})

    assert sorted((properties for _, properties in tile), key=len) == [{}, {"layer_a": "class_a", "layer_b": "-"}]


async def test_the_lens_tile_carries_each_roads_materials_as_numbers(road_graph_repository):
    """地図のレンズは、タイルの材料を地図の式で数として読む（文字で載ると、どの道も値の無い道になる）。材料の無い道は何も持たない。"""
    await _ingest_two_ways()

    tile = await _tile(road_graph_repository, Z, [_line(1), _line(2)],
                       {"1": {"lens_along": 12.3, "road_bearing_deg": 90.0}}, LENS_LAYER_NAME)

    assert sorted((properties for _, properties in tile), key=len) == [{}, {"lens_along": pytest.approx(12.3), "road_bearing_deg": pytest.approx(90.0)}]


#: 道1の高さの東西の線の点（西の端・真ん中・東の端）と、道1と交わらない道2の高さの線。
_WEST, _MIDDLE, _EAST = WAY_ORIGIN[0], WAY_ORIGIN[0] + WAY_STEP / 2, WAY_ORIGIN[0] + WAY_STEP
_LAT_1, _LAT_2 = WAY_ORIGIN[1] + WAY_STEP, WAY_ORIGIN[1] + WAY_STEP * 2
_WEST_HALF = shapely.LineString([(_WEST, _LAT_1), (_MIDDLE, _LAT_1)])
_EAST_HALF = shapely.LineString([(_MIDDLE, _LAT_1), (_EAST, _LAT_1)])
_EAST_HALF_DRAWN_WESTWARD = shapely.LineString([(_EAST, _LAT_1), (_MIDDLE, _LAT_1)])
_APART = shapely.LineString([(_WEST, _LAT_2), (_EAST, _LAT_2)])
_SAME: dict[str, str | float] = {"layer_a": "class_a"}
_ONE_WAY: dict[str, str | float] = {"layer_a": "class_a", ONE_WAY_PROPERTY: ONE_WAY_ALONG}


@pytest.mark.parametrize("z", [ROAD_SURFACE_TILE_MIN_ZOOM, ROAD_TILE_MAX_ZOOM])
@pytest.mark.parametrize(("second", "values_2", "values", "expected"), [
    (_EAST_HALF, _SAME, _SAME, [("LineString", _SAME)]),
    (_EAST_HALF, {"layer_a": "class_b"}, _SAME, [("LineString", _SAME), ("LineString", {"layer_a": "class_b"})]),
    (_APART, _SAME, _SAME, [("LineString", _SAME), ("LineString", _SAME)]),
    (_EAST_HALF_DRAWN_WESTWARD, _SAME, _SAME, [("LineString", _SAME)]),
    (_EAST_HALF_DRAWN_WESTWARD, _ONE_WAY, _ONE_WAY, [("LineString", _ONE_WAY), ("LineString", _ONE_WAY)]),
], ids=["つながる同じ値", "つながる違う値", "離れた同じ値", "逆に描いた同じ値", "逆に描いた一方通行"])
async def test_roads_with_the_same_values_are_joined_while_they_connect(
    road_graph_repository, z, second, values_2, values, expected
):
    """どのズームでも、層の値が同じでつながる道を1本の地物につなぎ、線の数を減らしてタイルを軽くする。離れた道は値が同じでも別の
    地物のままにする（規制の参考の層は押した地物を光らせるので、1つにすると押した道とつながらない同じ規制まで光る）。生成が辿れる
    向きを持つ道は線の向きを保つ——互いに逆に描いた2本を裏返してつなぐと、地図の山形が片方で逆を指す。"""
    await _ingest_two_ways()

    tile = await _tile(road_graph_repository, z, [_WEST_HALF, second], {"1": values, "2": values_2})

    assert sorted(tile, key=str) == sorted(expected, key=str)


@pytest.mark.parametrize("z", [ROAD_SURFACE_TILE_MIN_ZOOM, ROAD_TILE_MAX_ZOOM])
async def test_points_stay_points_beside_the_joined_lines(road_graph_repository, z):
    """曲がる所の標識・一時停止の点は、線と同じ値でも点のまま1つずつ載る（つなぐと消え、地図から標識が無くなる）。"""
    await _ingest_two_ways()
    points = [shapely.Point(_MIDDLE, _LAT_1), shapely.Point(_EAST, _LAT_1)]

    tile = await _tile(road_graph_repository, z, [_WEST_HALF, *points], {"1": _SAME, "2": _SAME, "3": _SAME})

    assert sorted(tile, key=str) == [("LineString", _SAME), ("Point", _SAME), ("Point", _SAME)]


async def test_a_wide_tile_with_many_roads_is_baked_in_seconds(road_graph_repository):
    """保存の無いタイルは開いた人の前で焼くので、広い縮尺に道が多くても待たせない。焼く手間はフィーチャーの数に比例する——
    フィーチャーと層の値を総当たりで比べる形になると、本番の広い縮尺のタイル（1枚に1万本前後）で十数秒、地図に道の線が出ない。
    手法: この数で、総当たりの形は5秒前後、比例する形は0.3秒前後かかるので、間の時間を上限にして両者を分ける。"""
    await _ingest_two_ways()
    count = 10_000
    x, y = (int(v) for v in tile_position(LON, LAT, ROAD_SURFACE_TILE_MIN_ZOOM))
    bbox = tile_bounds_lonlat(ROAD_SURFACE_TILE_MIN_ZOOM, x, y)
    step = (bbox.max_longitude - bbox.min_longitude) / count
    shapes = [shapely.to_wkb(shapely.LineString([(bbox.min_longitude + step * i, bbox.min_latitude),
                                                (bbox.min_longitude + step * i, bbox.max_latitude)])) for i in range(count)]
    keys = [str(i) for i in range(count)]

    started = time.perf_counter()
    await road_graph_repository.get_road_feature_tile_mvt(
        ROAD_SURFACE_LAYER_NAME, ROAD_SURFACE_TILE_MIN_ZOOM, x, y, bbox, keys, shapes,
        {key: {"layer_a": f"class_{int(key) % 6}"} for key in keys})

    assert time.perf_counter() - started < 2.0


async def test_the_names_of_the_roads_are_read_by_way(road_graph_repository):
    """押した道の小窓は名前を出す。名前の無い道は値を持たず、道の生データに無い道は載らない。"""
    await _ingest_two_ways()

    assert await road_graph_repository.get_way_names([1, 2, 3]) == {1: ("一番通り", None), 2: (None, None)}
