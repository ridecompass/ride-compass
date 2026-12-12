"""`services/region_service.py`——地域のレイヤー（路面・点のタイル）の配信と、道の窓・押した所に近い道・事故の収録年。

確かめるのは、焼けなかったタイル（範囲外）の空タイル、焼いたタイルを捨てるまでディスクから配るか。差し替えるのはDBの口だけで、
路面タイルが焼く地図の線の層の値の元の道路網は、本番と同じ置き場から読ませる（`tests/route_world.py: serve_road_network`）。

ここで見ないもの:
- キャッシュの読み書きの骨格 → `test_region_tile_cache.py`
- 作り直し・区分の書き換えが捨てること → `test_derive_cli.py`・`test_road_class_admin_routes.py`
- 焼き込むSQLが出す点 → `test_point_tiles.py`
- HTTPの受け渡し → `test_region_routes.py`
- 道の窓のレンズの値（地図のレンズと同じ値） → `test_region_lens.py`
"""

import dataclasses
import json

import numpy as np
import pytest

from app.infrastructure.region_tile_cache import discard_region_tiles
from app.infrastructure.point_tile_layers import POINT_TILE_LAYERS
from app.infrastructure.vector_tile import ROAD_SURFACE_LAYER_NAME, encode_empty_tile
from app.infrastructure.road_tile_layers import ROAD_TILE_LAYERS
from app.services.region_service import RegionService
from app.domain.material_catalog import HIGHWAY, ONEWAY
from app.domain.road_features import ONE_WAY_ALONG, ONE_WAY_PROPERTY
from app.domain.region import (
    DENSE_POINT_MIN_ZOOM, ROAD_AT_PROPERTIES, ROAD_SURFACE_ALL_WAYS_MIN_ZOOM, ROAD_SURFACE_TILE_MIN_ZOOM, ROAD_TILE_MIN_ZOOM, tile_bounds_lonlat)
from app.domain.road_network_build import NetworkRegulations
from app.domain.time_frames import StaleTimeFrameError
from app.domain.regulation_reference import ReferenceHit
from app.domain.traffic_regulation import REGULATION_KINDS, RegulationKind, RegulationPlace, RegulationSlot
from app.domain.turn_signs import TURN_SIGN_PROPERTY
from app.services.time_frame_service import TimeFrameService, new_frame_cache
from tests.road_class_fixture import classification, fact_is, replaced_road_classes, road_classes
from tests.road_network_fixture import road_network
from tests.route_world import Weather, grid_network, serve_road_network


Z, X, Y = 14, 14551, 6447
POINT_LAYER = next(iter(POINT_TILE_LAYERS.values()))


class _TileRepository:
    """路面・点のMVTを焼く口だけを持つフェイク。取込範囲外はNone。"""

    def __init__(self, tile: bytes | None = None):
        self.tile = tile

    async def get_road_feature_tile_mvt(self, layer_name, z, x, y, bbox, feature_keys, shapes, layer_values):
        return self.tile

    async def get_tile_mvt(self, sql, layer_name, z, x, y, bbox):
        return self.tile


def _road_surface_tile(service, frame=None):
    return service.get_road_surface_tile(ROAD_TILE_LAYERS["road_surface"], Z, X, Y, frame, TimeFrameService(Weather(), new_frame_cache()))


def _point_tile(service):
    return service.get_sql_tile(POINT_LAYER.name, POINT_LAYER.source_layer, POINT_LAYER.sql, Z, X, Y)


@pytest.mark.parametrize(("serve", "empty_tile"), [
    (_road_surface_tile, encode_empty_tile(ROAD_SURFACE_LAYER_NAME)),
    # 点のレイヤーも同じ道で配る。空タイルは自分のsource-layerを名乗る。
    (_point_tile, encode_empty_tile(POINT_LAYER.source_layer)),
], ids=["範囲外", "点のレイヤー"])
async def test_a_tile_outside_the_coverage_is_the_empty_tile_of_its_layer(serve, empty_tile, road_network_root):
    await serve_road_network(road_network_root, grid_network())
    service = RegionService(repository=_TileRepository(tile=None))

    assert await serve(service) == empty_tile


async def test_a_baked_tile_is_served_from_disk_until_the_region_tiles_are_discarded(road_network_root):
    """焼いたタイルはDBが変わってもディスクから配り続け、作り直しの終わりに捨てると焼き直す。"""
    await serve_road_network(road_network_root, grid_network())
    repository = _TileRepository(tile=b"first")
    service = RegionService(repository=repository)
    await _road_surface_tile(service)

    repository.tile = b"second"
    kept = await _road_surface_tile(service)
    discard_region_tiles()

    assert (kept, await _road_surface_tile(service)) == (b"first", b"second")


async def test_a_tile_of_a_frame_outside_the_current_frames_is_refused(road_network_root):
    """終わったコマ・作り直す前の道路網のコマの印では、どのズームでも焼かない（前の効き方で焼いたタイルを今のものとして配らない）。"""
    await serve_road_network(road_network_root, grid_network())
    service = RegionService(repository=_TileRepository(tile=b"tile"))
    time_frames = TimeFrameService(Weather(), new_frame_cache())

    for z in (ROAD_SURFACE_TILE_MIN_ZOOM, ROAD_TILE_MIN_ZOOM):
        with pytest.raises(StaleTimeFrameError):
            await service.get_road_surface_tile(ROAD_TILE_LAYERS["road_surface"], z, X >> (Z - z), Y >> (Z - z), "0-unknown", time_frames)


#: タイル`Z/X/Y`の中を東へ2区間の道。
_ONE_WAY = 900
_ONE_WAY_NODES = {9000 + i: (35.755, 139.730 + i * 0.001) for i in range(3)}


def _daytime_one_way_network():
    """道900の区間0だけに、昼（8〜20時）だけ自転車も対象の一方通行（道の向きにだけ走れる）が当たる道路網。"""
    daytime = RegulationSlot(True, hours_from=8 * 60, hours_to=20 * 60)
    return road_network(
        _ONE_WAY_NODES, {(_ONE_WAY, i): (9000 + i, 9001 + i) for i in range(2)},
        numeric={ONEWAY: lambda rows: [1.0] * len(rows.way)},
        regulations=NetworkRegulations(
            regulation_count=1, regulation_kind=np.full(1, REGULATION_KINDS.index(RegulationKind.ONE_WAY)),
            hit_way=np.array([_ONE_WAY]), hit_segment=np.array([0]), hit_regulation=np.array([0]),
            hit_forward=np.zeros(1, dtype=np.int64),
            slot_regulation=np.array([0]), slot_values=np.array([daytime.as_values()], dtype=np.int16)))


class _BakedValues:
    """路面タイルの口は焼く層の値をそのまま返し、道の名前の口はどの道にも名前が無い代役。"""

    async def get_road_feature_tile_mvt(self, layer_name, z, x, y, bbox, feature_keys, shapes, layer_values):
        return json.dumps(layer_values, sort_keys=True).encode()

    async def get_way_names(self, ids):
        return {}


class _CountingBakedValues(_BakedValues):
    """焼いた回数を数える`_BakedValues`。"""

    baked = 0

    async def get_road_feature_tile_mvt(self, *args):
        self.baked += 1
        return await super().get_road_feature_tile_mvt(*args)


async def _day_and_night_frames(time_frames: TimeFrameService) -> tuple[str, str]:
    """規制が効く昼（8〜20時）に始まるコマと、効かない夜に始まるコマの印。"""
    frames = (await time_frames.frames()).road_surface
    day = next(frame.key for frame in frames if 8 <= frame.start.hour < 20)
    night = next(frame.key for frame in frames if not 8 <= frame.start.hour < 20)
    return day, night


async def test_the_frames_of_the_departure_paint_a_timed_rule_only_where_it_is_active_then(road_network_root):
    """路面タイルは、タイルが描く区間に当たる規制の効き方でコマごとに焼き分け（夜に焼いたタイルを昼のコマへ返さない）、効く時刻だけ
    当たる区間に一方通行の向きを付け、効かない時刻は区間をつなぐ。"""
    await serve_road_network(road_network_root, _daytime_one_way_network())
    service, time_frames = RegionService(repository=_BakedValues()), TimeFrameService(Weather(), new_frame_cache())
    day, night = await _day_and_night_frames(time_frames)

    at_night = json.loads(await service.get_road_surface_tile(ROAD_TILE_LAYERS["road_surface"], Z, X, Y, night, time_frames))
    by_day = json.loads(await service.get_road_surface_tile(ROAD_TILE_LAYERS["road_surface"], Z, X, Y, day, time_frames))

    assert at_night == {}
    assert {key: values.get(ONE_WAY_PROPERTY) for key, values in by_day.items()} == {"900-0": ONE_WAY_ALONG}


class _ReferenceReads(_TileRepository):
    """参考の層の当たりを読む口が、点を読むかを覚えるフェイク。当たりは無い。"""

    def __init__(self):
        super().__init__(b"")
        self.points: list[bool] = []

    async def get_reference_regulations(self, bbox, *, points):
        self.points.append(points)
        return [], {}


async def test_the_reference_tile_reads_its_marks_only_at_the_zoom_dense_points_are_drawn():
    """参考の層のタイルは、一時停止と曲がる所の点を、密な点を描くズームのタイルでだけ読む（引いたタイルは縞・帯の区間だけ）。"""
    repository = _ReferenceReads()
    service = RegionService(repository=repository)

    for z in (DENSE_POINT_MIN_ZOOM - 1, DENSE_POINT_MIN_ZOOM):
        await service.get_regulation_reference_tile(ROAD_TILE_LAYERS["regulation_reference"], z, X << (z - Z), Y << (z - Z))

    assert repository.points == [False, True]


class _ReferenceHits(_TileRepository):
    """参考の層の当たりとして、道`ways`の区間0に通行止めを1件ずつ返し、焼く口は焼いたフィーチャーの鍵を返すフェイク。"""

    def __init__(self, ways):
        super().__init__()
        self.ways = ways

    async def get_reference_regulations(self, bbox, *, points):
        return [ReferenceHit(f"r{way}", RegulationKind.TRAFFIC_CLOSURE, RegulationPlace.EDGE, way, 0, None, None, b"")
                for way in self.ways], {}

    async def get_road_feature_tile_mvt(self, layer_name, z, x, y, bbox, feature_keys, shapes, layer_values):
        return json.dumps(feature_keys).encode()


async def test_a_zoomed_out_reference_tile_leaves_out_the_regulations_on_the_ways_of_the_detail_classes(road_network_root):
    """参考の層は、引いた地図で描かない区分の細い道の規制を、全部の道を描くズームより引くと載せない（自転車の通行規制の層が描かない道に、
    参考の規制だけが浮いて見えない）。寄せれば載せる。"""
    kinds = {1: "residential", 2: "footway"}
    await serve_road_network(road_network_root, road_network(
        {way * 10 + end: (35.0 + way * 0.001, 139.0 + end * 0.001) for way in kinds for end in (0, 1)},
        {(way, 0): (way * 10, way * 10 + 1) for way in kinds},
        categorical={HIGHWAY: lambda rows: [kinds[way] for way in rows.way.tolist()]}))
    definitions = road_classes({"kind": classification({"road": [fact_is(HIGHWAY, "residential")],
                                                        "walk": [fact_is(HIGHWAY, "footway")]})},
                               detail_classes={"kind": ["walk"]})
    service = RegionService(repository=_ReferenceHits(kinds))

    with replaced_road_classes(definitions):
        drawn = [json.loads(await service.get_regulation_reference_tile(
            ROAD_TILE_LAYERS["regulation_reference"], z, X >> (Z - z), Y >> (Z - z)))
            for z in (ROAD_SURFACE_ALL_WAYS_MIN_ZOOM - 1, ROAD_SURFACE_ALL_WAYS_MIN_ZOOM)]

    assert drawn == [["r1/1/0"], ["r1/1/0", "r2/2/0"]]


def _daytime_turn_network():
    """寄せた縮尺のタイル（`Z/X/Y`の中の`domain/region.py: DENSE_POINT_MIN_ZOOM`のタイル。座標と一緒に返す）の中の十字路で、南から入って左右へ
    曲がるのを、昼（8〜20時）だけ自転車も対象の規制1件で禁じた道路網。"""
    x, y = X << (DENSE_POINT_MIN_ZOOM - Z), Y << (DENSE_POINT_MIN_ZOOM - Z)
    bounds = tile_bounds_lonlat(DENSE_POINT_MIN_ZOOM, x, y)
    lat, lon = (bounds.min_latitude + bounds.max_latitude) / 2, (bounds.min_longitude + bounds.max_longitude) / 2
    step = (bounds.max_latitude - bounds.min_latitude) / 8
    regulations = dataclasses.replace(
        NetworkRegulations.none(), regulation_count=1,
        regulation_kind=np.full(1, REGULATION_KINDS.index(RegulationKind.TURN_PROHIBITION)),
        slot_regulation=np.array([0]),
        slot_values=np.array([RegulationSlot(True, hours_from=8 * 60, hours_to=20 * 60).as_values()], dtype=np.int16),
        turns=np.array([[10, 0, 1, 30, 0, 0], [10, 0, 1, 40, 0, 0]]))
    network = road_network(
        {1: (lat - step, lon), 2: (lat + step, lon), 3: (lat, lon - step), 4: (lat, lon + step), 5: (lat, lon)},
        {(10, 0): (1, 5), (20, 0): (5, 2), (30, 0): (5, 3), (40, 0): (5, 4)}, regulations=regulations)
    return network, x, y


async def test_a_close_tile_carries_the_turn_sign_only_in_the_frames_the_prohibition_binds(road_network_root):
    """寄せた縮尺の路面タイルは、昼（8〜20時）だけ自転車も対象の曲がる所の禁止の標識を、効くコマにだけ載せる（夜に焼いたタイルを
    昼のコマへ返さない）。十字路で南から入って左右を禁じると、標識は直進だけを通す。"""
    network, x, y = _daytime_turn_network()
    await serve_road_network(road_network_root, network)
    service, time_frames = RegionService(repository=_BakedValues()), TimeFrameService(Weather(), new_frame_cache())
    day, night = await _day_and_night_frames(time_frames)

    signs = {frame: [values[TURN_SIGN_PROPERTY] for values in json.loads(
        await service.get_road_surface_tile(ROAD_TILE_LAYERS["road_surface"], DENSE_POINT_MIN_ZOOM, x, y, frame, time_frames)).values() if TURN_SIGN_PROPERTY in values]
             for frame in (night, day)}

    assert signs == {night: [], day: ["s"]}


async def test_a_tile_too_far_out_for_turn_signs_is_baked_once_for_frames_differing_only_in_the_prohibition(road_network_root):
    """標識を載せない引いた縮尺のタイルは、曲がる所の禁止の効き方だけが違うコマどうしで焼き分けない（同じ中身を焼き直さない）。"""
    network, _, _ = _daytime_turn_network()
    await serve_road_network(road_network_root, network)
    repository = _CountingBakedValues()
    service, time_frames = RegionService(repository=repository), TimeFrameService(Weather(), new_frame_cache())

    for frame in await _day_and_night_frames(time_frames):
        await service.get_road_surface_tile(ROAD_TILE_LAYERS["road_surface"], Z, X, Y, frame, time_frames)

    assert repository.baked == 1


async def test_a_pressed_road_carries_the_layer_values_of_the_frame_the_map_paints(road_network_root):
    """押した所に近い道は、地図が塗っているコマの時刻の層の値を載せ（小窓の層の行が地図の線の色と同じ値になる）、その値も同じ
    区間をつなぐ。一方通行の区間0を押すと、昼はその区間だけが片向きの線、夜は道の2区間がつながった両向きの線になる。"""
    await serve_road_network(road_network_root, _daytime_one_way_network())
    service, time_frames = RegionService(repository=_BakedValues()), TimeFrameService(Weather(), new_frame_cache())
    day, night = await _day_and_night_frames(time_frames)
    lat, lon = _ONE_WAY_NODES[9000]

    pressed = {frame: (await service.roads_at(lon + 0.0005, lat, ROAD_TILE_MIN_ZOOM, 10.0, frame, time_frames))[0]
               for frame in (day, night)}

    assert [(road.properties[ROAD_AT_PROPERTIES["feature_key"]], road.travel_against)
            for road in (pressed[day], pressed[night])] == [("900-0", False), ("900-0-1", True)]


# --- 道の窓 ---


class _UnusedLens:
    """道が見つからなければ、レンズの値は求めない。"""

    async def inspect(self, *args):
        raise AssertionError("道の見つからない窓のレンズを求めた")

# --- 事故データ収録年数 ---


