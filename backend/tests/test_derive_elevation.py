"""標高の派生（`derive_elevation.derive`）。

手元へ写したタイル（置き場は一時ディレクトリ）から、区間の標高が画素ごとに
配信元の定める順で採られることを見る。配信元の文書:

> 航空レーザ測量（DEM5A）のデータが存在しない箇所では、航空レーザ測量（DEM5A）→
> 写真測量（DEM5B, DEM5C）→1/2.5万地形図等高線（DEM10B）の順で存在する最も計測精度の良い
> 標高タイルの値が参照され（https://maps.gsi.go.jp/development/hyokochi.html ）

z15のタイルTを4つの区画に分け、製品ごとに値のある区画を変えて置く（―は欠測）:

| 区画（Tの画素） | dem5a | dem5b | dem（z14） | 採られる値 |
|---|---|---|---|---|
| 上・左 | 10 | 20 | 99 | 10（全部にある） |
| 上・右 | ― | 20 | 99 | 20（上位が欠けた画素だけ下位で埋まる） |
| 下・左 | 10 | ― | ― | 10 |
| 下・右の左寄り | ― | ― | 30 | 30（ズームの違う製品の画素を引ける） |
| 下・右の右寄り | ― | ― | ― | 無し（どの製品にも無い） |

ここで見ないもの:
- 橋・トンネルとみなすタグの値の一つずつ——値の並びは`domain/material_sql.py`が持ち、ここは橋と
  トンネルの1つずつだけを通す
- 点の間から勾配と獲得標高を出すこと → `test_elevation_values.py`
- 道に沿った平均の計算 → `test_road_average.py`
"""

import functools
import json

import asyncpg
import numpy as np
import pytest
import pytest_asyncio

from app.batch import derive_topology
from app.batch.derive_elevation import CHUNK_POINTS
from app.domain.gsi_tiles import ROAD_CENTERLINE_ZOOM
from app.domain.region import tile_bounds_lonlat, tile_position, tiles_covering_bbox
from app.infrastructure import dem_tile_store, road_centerline
from app.domain.road_classes import EMPTY_ROAD_CLASSES
from tests.conftest import empty_ingested_tables
from tests.profile_fixture import summarize_profile
from tests.source_ingest import derive_elevation_at_default_step, gsi_dem_png, ingest_records, way_record

# moduleスコープのroad_graph_engine（conftest.py）の上のDBを使うため、.claude/rules/testing-backend.mdのパターン2どおり
# loop_scope="module"が必須。
pytestmark = pytest.mark.asyncio(loop_scope="module")

#: タイルT。x・yとも偶数なので、z14の親タイルの左上の4分の1に当たる。
ZOOM, X, Y = 15, 29100, 12902
PARENT = (14, X // 2, Y // 2)
SIZE = 256

#: 区画ごとの (wayのid, 頂点を置くTの画素(行, 列)の組, 採られるはずの標高)。
CASES = (
    (1, ((40, 40), (40, 44)), 10.0),
    (2, ((40, 200), (40, 204)), 20.0),
    (3, ((200, 40), (200, 44)), 10.0),
    (4, ((200, 150), (200, 154)), 30.0),
    (5, ((200, 230), (200, 234)), None),
)


@functools.cache
def _tile_png(value) -> bytes:
    """`value(行, 列)`が返す値（Noneは欠測）で埋めた、配信元と同じ形の1枚。画素ごとに値を求めるので、テストごとに作り直さない。"""
    return gsi_dem_png([[value(r, c) for c in range(SIZE)] for r in range(SIZE)])


def _dem5a(r, c):
    return 10.0 if c < 128 else None


def _dem5b(r, c):
    return 20.0 if r < 128 else None


def _dem10b(pr, pc):
    """親タイルの画素 (pr, pc) は、Tの画素 (2pr, 2pc) からの2×2を覆う。"""
    if pr < 64 and pc < 128:
        return 99.0
    if 64 <= pr < 128 and 64 <= pc < 96:
        return 30.0
    return None


def _pixel_center(r: int, c: int) -> tuple[float, float]:
    """Tの画素 (r, c) の中心の (経度, 緯度)。z23のタイル1枚がちょうどz15の1画素に当たる。"""
    b = tile_bounds_lonlat(ZOOM + 8, X * SIZE + c, Y * SIZE + r)
    return ((b.min_longitude + b.max_longitude) / 2, (b.min_latitude + b.max_latitude) / 2)


def _way(way_id: int, pixels, tags: dict[str, str] | None = None):
    """Tの画素`pixels`の中心を頂点に通る道。"""
    return way_record(way_id, [_pixel_center(r, c) for r, c in pixels],
                      [way_id * 10 + i for i in range(len(pixels))], tags)


def _looped(way_id: int, pixels, tags: dict[str, str] | None = None):
    """`_way`の道と、その終わりから始まりへ、両端の中ほどから4画素下を回って戻る構造物でない道（区間を作る段は行き止まりの
    枝を道路網に入れないので、輪にする）。戻る道の値は見ない。"""
    (r0, c0), (r1, c1) = pixels[0], pixels[-1]
    back = way_id + 1000
    return [_way(way_id, pixels, tags),
            way_record(back, [_pixel_center(*pixel) for pixel in (pixels[-1], ((r0 + r1) // 2 + 4, (c0 + c1) // 2), pixels[0])],
                       [way_id * 10 + len(pixels) - 1, back * 10, way_id * 10])]


async def _summaries(conn: asyncpg.Connection, way_ids) -> dict[int, dict[str, float | None]]:
    """道（区間1つ）ごとの表の断面を、道路網の配列と同じ要約にする。行の無い道は返らない。"""
    rows = await conn.fetch("SELECT osm_way_id, elevation_profile_m, elevation_profile_along_m FROM edge_elevation"
                            " WHERE osm_way_id = ANY($1::bigint[])", list(way_ids))
    return {r["osm_way_id"]: summarize_profile(r["elevation_profile_m"], r["elevation_profile_along_m"]) for r in rows}


async def _ends(conn: asyncpg.Connection, way_ids) -> dict[int, tuple[float | None, float | None]]:
    """道ごとの、断面の始まりと終わりの標高。行の無い道は (None, None)。"""
    summaries = await _summaries(conn, way_ids)
    return {way_id: (summaries[way_id]["start_elevation_m"], summaries[way_id]["end_elevation_m"]) if way_id in summaries
            else (None, None) for way_id in way_ids}


#: 置くタイル（製品, ズーム, x, y）と、その画素の値。dem5c はタイルTを持たない。
TILES = {
    ("dem5a", ZOOM, X, Y): _dem5a,
    ("dem5b", ZOOM, X, Y): _dem5b,
    ("dem", *PARENT): _dem10b,
}


@pytest_asyncio.fixture(loop_scope="module")
async def elevation_conn(derive_conn, dem_tile_root, road_centerline_root):
    for (product, zoom, x, y), value in TILES.items():
        dem_tile_store.write_tile(dem_tile_root, product, zoom, x, y, _tile_png(value))
    await empty_ingested_tables(derive_conn)
    await ingest_records("osm_way", [r for way_id, pixels, _ in CASES for r in _looped(way_id, pixels)], conn=derive_conn)
    async with derive_conn.transaction():
        await derive_topology.derive(derive_conn, road_classes=EMPTY_ROAD_CLASSES)
        await derive_elevation_at_default_step(derive_conn)
    return derive_conn


async def test_each_pixel_takes_the_most_accurate_product_that_has_a_value(elevation_conn):
    got = await _ends(elevation_conn, [way_id for way_id, _pixels, _ in CASES])
    assert got == {way_id: (expected, expected) for way_id, _pixels, expected in CASES}


async def test_rerun_without_a_product_keeps_no_value_only_that_product_gave(elevation_conn, dem_tile_root):
    """置き場から製品のタイルを除いて流し直すと、その製品だけが値を持っていた区間は値を失い、ほかは変わらない。
    タイルが1枚も無くなれば、どの区間も値を持たない。"""

    async def elevations() -> dict[int, float | None]:
        return {way_id: start for way_id, (start, _end) in (await _ends(
            elevation_conn, [way_id for way_id, _pixels, _ in CASES])).items()}

    async def rerun() -> dict[int, float | None]:
        await derive_elevation_at_default_step(elevation_conn)
        return await elevations()

    def remove(*products: str) -> None:
        for product, zoom, x, y in TILES:
            if product in products:
                dem_tile_store.tile_path(dem_tile_root, product, zoom, x, y).unlink()

    remove("dem")
    without_dem = await rerun()
    remove("dem5a", "dem5b")
    without_any = await rerun()

    assert without_dem == {way_id: None if way_id == 4 else expected
                           for way_id, _pixels, expected in CASES}
    assert without_any == dict.fromkeys(without_dem)


#: 谷を渡る形の頂点列。左上（10m）→右上（20m）→左上（10m）で、地表は上って下る。
VALLEY_PIXELS = ((40, 40), (40, 200), (40, 44))


@pytest.mark.parametrize("structure", [{"bridge": "viaduct"}, {"tunnel": "yes"}])
async def test_a_bridge_or_tunnel_does_not_climb_the_terrain_under_it(elevation_conn, structure):
    """浮いた橋・地中のトンネルの区間は、下の地表の起伏を上り下りに数えない。同じ形のタグの無い道は数える。"""
    await ingest_records("osm_way", [
        *(r for way_id, pixels, _ in CASES for r in _looped(way_id, pixels)),
        *_looped(11, VALLEY_PIXELS), *_looped(12, VALLEY_PIXELS, structure)], conn=elevation_conn)
    async with elevation_conn.transaction():
        await derive_topology.derive(elevation_conn, road_classes=EMPTY_ROAD_CLASSES)
        await derive_elevation_at_default_step(elevation_conn)

    summaries = await _summaries(elevation_conn, [11, 12])
    assert {way_id: (s["elevation_gain_m"], s["elevation_loss_m"]) for way_id, s in summaries.items()} == {
        11: (pytest.approx(10.0, abs=0.05), pytest.approx(10.0, abs=0.05)), 12: (0.0, 0.0)}


@pytest.mark.parametrize(("profile_step_m", "profile_tolerance_m", "climb"),
                         [(50.0, 0.3, (10.0, 10.0)), (5000.0, 0.3, (0.0, 0.0)), (50.0, 20.0, (0.0, 0.0))],
                         ids=["間隔が細かい", "間隔が区間より長い", "閾値が起伏より高い"])
async def test_the_step_and_the_tolerance_decide_how_fine_a_rise_and_fall_is_counted(
        elevation_conn, profile_step_m, profile_tolerance_m, climb):
    """谷を渡って戻る区間（約770m）の上り下りは、間隔で区間に沿って引いた点を閾値で間引いて数える。間隔が区間より長ければ
    両端の2点だけになり、閾値より低い起伏は揺れとして消える。残した点の位置は、標高と同じ並びで区間の始まりから終わりまで。"""
    await ingest_records("osm_way", _looped(11, VALLEY_PIXELS), conn=elevation_conn)
    async with elevation_conn.transaction():
        await derive_topology.derive(elevation_conn, road_classes=EMPTY_ROAD_CLASSES)
        await derive_elevation_at_default_step(elevation_conn, profile_step_m=profile_step_m,
                                               profile_tolerance_m=profile_tolerance_m)

    row = await elevation_conn.fetchrow(
        "SELECT ee.elevation_profile_m, ee.elevation_profile_along_m, e.distance_m"
        " FROM edge_elevation ee JOIN road_edges e USING (osm_way_id, segment_index) WHERE ee.osm_way_id = 11")
    summary = summarize_profile(row["elevation_profile_m"], row["elevation_profile_along_m"])
    assert (summary["elevation_gain_m"], summary["elevation_loss_m"]) == pytest.approx(climb, abs=0.05)
    along = row["elevation_profile_along_m"]
    assert len(along) == len(row["elevation_profile_m"])
    assert (along[0], along == sorted(along), along[-1]) == (0.0, True, pytest.approx(row["distance_m"], rel=1e-6))


#: 谷を置くタイル（Tの右隣）の、谷の行と、谷の外の高さ・谷底の高さ。
GORGE_ROW, ROAD_M, GORGE_M = 40, 20.0, 12.0


def _write_centerlines(row: int, states: list[tuple[str, tuple[int, int]]]) -> None:
    """Tの右隣のタイルの行`row`に沿った、国土地理院の道路中心線（状態, 列の範囲）を置く。"""
    features = [{"type": "Feature", "properties": {"state": state},
                 "geometry": {"type": "LineString", "coordinates": [_pixel_center(row, SIZE + c) for c in ends]}} for state, ends in states]
    for x, y in tiles_covering_bbox(tile_bounds_lonlat(ZOOM, X + 1, Y), ROAD_CENTERLINE_ZOOM):
        road_centerline.write_tile(x, y, json.dumps({"type": "FeatureCollection", "features": features}).encode())


@pytest.mark.parametrize(("product", "gorge", "structure", "at", "mapped", "flat"), [
    ("dem5a", (100, 120), "bridge", (102, 118), [], True),
    ("dem5a", (100, 120), "bridge", (104, 116), [], False),
    ("dem", (100, 120), "bridge", (104, 116), [], True),
    ("dem5a", (100, 120), "bridge", (104, 116), [("通常部", (60, 102)), ("橋・高架", (102, 119)), ("通常部", (119, 170))], True),
    ("dem5a", (100, 120), "tunnel", (104, 116), [("トンネル", (102, 119))], True),
    ("dem5a", (100, 120), "bridge", (104, 116), [("橋・高架", (104, 115)), ("通常部", (115, 118)), ("橋・高架", (118, 121))], False),
    ("dem5a", (110, 111), "bridge", (109, 111), [], True),
    ("dem5a", (110, 111), "bridge", (110, 111), [], False),
], ids=["谷が橋のすぐ外まで掛かる", "谷が橋の外の遠くまで続く", "10mの標高ではすぐ外が広い", "そこまで国土地理院の橋が続く", "そこまで国土地理院のトンネルが続く",
        "国土地理院の橋が切れた先の、別の橋", "5m以上の橋", "5m未満の橋"])
async def test_the_ground_a_structure_does_not_run_on_makes_no_slope(elevation_conn, dem_tile_root, product, gorge, structure, at, mapped, flat):
    """谷を渡る平らな道は、橋・トンネルの範囲とそのすぐ外の標高を使わないので、橋にも、つながるどの道にも坂が出ない。範囲の外の谷と、
    標高から取り除かれない短い橋の下は、坂のまま残る。"""
    def ground(r, c):
        return GORGE_M if gorge[0] <= c <= gorge[1] and abs(r - GORGE_ROW) <= 2 else ROAD_M

    if product == "dem5a":
        dem_tile_store.write_tile(dem_tile_root, "dem5a", ZOOM, X + 1, Y, _tile_png(ground))
    else:  # 親のタイルの右上の4分の1が、Tの右隣に当たる。
        dem_tile_store.write_tile(dem_tile_root, "dem", *PARENT, gsi_dem_png(
            [[ground(2 * r, 2 * c - SIZE) for c in range(SIZE)] for r in range(SIZE)]))
    _write_centerlines(GORGE_ROW, mapped)
    west, begin, finish, east = (_pixel_center(GORGE_ROW, SIZE + c) for c in (60, *at, 170))
    south = _pixel_center(GORGE_ROW + 30, SIZE + at[1])
    await ingest_records("osm_way", [
        way_record(70, [west, begin], [700, 701]), way_record(71, [begin, finish], [701, 702], {structure: "yes"}),
        way_record(72, [finish, east], [702, 703]), way_record(73, [east, south, west], [703, 730, 700]),
        way_record(74, [finish, south], [702, 730])], conn=elevation_conn)
    async with elevation_conn.transaction():
        await derive_topology.derive(elevation_conn, road_classes=EMPTY_ROAD_CLASSES)
        await derive_elevation_at_default_step(elevation_conn, profile_step_m=5.0)

    heights = [z for r in await elevation_conn.fetch("SELECT elevation_profile_m AS z FROM edge_elevation") for z in r["z"]]
    assert (len(heights) >= 12, max(heights) - min(heights) < 0.01) == (True, flat)


async def test_a_centerline_tile_that_is_not_json_is_not_used(road_centerline_root):
    """配信元の本文が JSON として読めないタイル（数でない「30.」が混じる）では、道は橋の上と読まれない。"""
    lon, lat = _pixel_center(GORGE_ROW, SIZE + 110)
    x, y = (int(position) for position in tile_position(lon, lat, ROAD_CENTERLINE_ZOOM))
    line = {"type": "LineString", "coordinates": [_pixel_center(GORGE_ROW, SIZE + c) for c in (104, 116)]}
    body = json.dumps({"features": [{"properties": {"Width": 30.0, "state": "橋・高架"}, "geometry": line}]})

    def read(content):
        road_centerline.write_tile(x, y, content.encode())
        return road_centerline.road_states(np.array([lon]), np.array([lat]), np.array([[1.0, 0.0]])).tolist()

    assert (read(body), read(body.replace("30.0", "30."))) == ([0], [-1])


async def test_an_inner_node_of_a_structure_is_interpolated_from_the_nodes_leading_outside(elevation_conn):
    """途中の頂点で2本に分かれた橋の、その頂点（真下は 20m）は、外へつながる両端（10m・20m）の間を距離で直線に補う（15m）。
    道45は道41〜44を輪にする。"""
    await ingest_records("osm_way", [
        way_record(41, [_pixel_center(40, 100), _pixel_center(40, 130)], [410, 411], {"bridge": "yes"}),
        way_record(42, [_pixel_center(40, 130), _pixel_center(40, 160)], [411, 421], {"bridge": "yes"}),
        way_record(43, [_pixel_center(40, 90), _pixel_center(40, 100)], [430, 410]),
        way_record(44, [_pixel_center(40, 160), _pixel_center(40, 170)], [421, 440]),
        way_record(45, [_pixel_center(40, 170), _pixel_center(80, 130), _pixel_center(40, 90)], [440, 450, 430])],
        conn=elevation_conn)
    async with elevation_conn.transaction():
        await derive_topology.derive(elevation_conn, road_classes=EMPTY_ROAD_CLASSES)
        await derive_elevation_at_default_step(elevation_conn)

    ends = await _ends(elevation_conn, [41, 42])
    assert (ends[41][1], ends[42][0]) == pytest.approx((15.0, 15.0), abs=0.05)


async def test_the_heights_are_averaged_along_the_road_into_the_straightest_road_beyond(elevation_conn):
    """段（10mから20m）の手前で区間が切れた道の断面は、曲がる道と階段があっても、まっすぐ続く道まで含めて平均した高さになり、切れていない道の
    同じ所と同じ値を採る。まっすぐ続くのが階段だけの道は、続く先が無い。"""
    cut, turn = _pixel_center(40, 126), _pixel_center(80, 126)
    await ingest_records("osm_way", [
        way_record(61, [_pixel_center(40, 100), cut], [610, 611]),
        way_record(62, [cut, _pixel_center(40, 200)], [611, 620]),
        way_record(63, [cut, turn], [611, 630]),
        way_record(64, [_pixel_center(40, 200), turn, _pixel_center(40, 100)], [620, 630, 610]),
        *_looped(65, ((42, 100), (42, 200))),
        way_record(66, [_pixel_center(120, 100), _pixel_center(120, 126)], [660, 661]),
        way_record(67, [_pixel_center(120, 126), _pixel_center(120, 200)], [661, 670], {"highway": "steps"}),
        way_record(68, [_pixel_center(120, 200), _pixel_center(127, 126), _pixel_center(120, 100)], [670, 680, 660])],
        conn=elevation_conn)
    async with elevation_conn.transaction():
        await derive_topology.derive(elevation_conn, road_classes=EMPTY_ROAD_CLASSES)
        await derive_elevation_at_default_step(elevation_conn, profile_step_m=1.0, profile_tolerance_m=0.0)

    profiles = {r["osm_way_id"]: r for r in await elevation_conn.fetch(
        "SELECT osm_way_id, elevation_profile_m AS z, elevation_profile_along_m AS along FROM edge_elevation")}
    whole, before = profiles[65], profiles[61]
    assert before["z"][-1] == pytest.approx(np.interp(before["along"][-1], whole["along"], whole["z"]), abs=0.2)
    assert before["z"][-1] > 11.0
    assert profiles[66]["z"][-1] == 10.0


async def test_splitting_the_roads_into_chunks_does_not_change_any_value(elevation_conn):
    """区間を点の数で塊に分けて流しても、どの区間の値も変わらない。1点ごとに切ると区間がそれぞれ別の塊に入り、橋の端を
    共有する橋と続く道も別の塊になる——どちらも直した端の値を採る。"""
    end = _pixel_center(40, 126)
    await ingest_records("osm_way", [
        *(r for way_id, pixels, _ in CASES for r in _looped(way_id, pixels)),
        *_looped(11, VALLEY_PIXELS), *_looped(12, VALLEY_PIXELS, {"tunnel": "yes"}),
        way_record(21, [_pixel_center(40, 100), end], [210, 211], {"bridge": "yes"}),
        way_record(22, [end, _pixel_center(40, 200)], [211, 221]),
        way_record(24, [_pixel_center(40, 200), _pixel_center(80, 150), _pixel_center(40, 100)], [221, 240, 210])],
        conn=elevation_conn)
    tables = {}
    for chunk_points in (CHUNK_POINTS, 1):
        async with elevation_conn.transaction():
            await derive_topology.derive(elevation_conn, road_classes=EMPTY_ROAD_CLASSES)
            await derive_elevation_at_default_step(elevation_conn, chunk_points=chunk_points)
        tables[chunk_points] = [dict(r) for r in await elevation_conn.fetch(
            "SELECT * FROM edge_elevation ORDER BY osm_way_id, segment_index")]

    assert {r["osm_way_id"] for r in tables[1]} >= {11, 12, 21, 22}
    assert tables[1] == tables[CHUNK_POINTS]
