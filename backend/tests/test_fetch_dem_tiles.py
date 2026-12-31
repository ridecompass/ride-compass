"""標高タイルの取得（アダプタ`gsi_dem_tile`の取得）。

入口は取得の入口（`app/batch/fetch_cli.py: fetch_sources`）。道はテストDBへ取込の入口から入れ、配信元はrespxの経路の代役に、
置き場は一時ディレクトリに差し替える。取る製品とズームは本物のプロファイルの宣言から導く。
見るのは、取り込んだ道が通るタイル（道から1画素の内に掛かる隣のタイルを含む）だけを、宣言した製品ごとにPNG形式のURLから取り、
返ったものをタイルごとに置いて404は置かないこと。道の通らないタイルを取ると、公共の配信元へ範囲の全タイルぶんを求め、
置き場が道の無い山や海のタイルで埋まる。隣のタイルを取らないと、タイルの端の点が隣の画素を読めず、境で値が段になる。
どの製品も1枚も返さないときは、前のタイルを残すこと（消すと、作り直しがどの区間も標高の無いものに入れ替える）。

ここで見ないもの:
- 置き場のパスの形（`app/infrastructure/dem_tile_store.py`）→ 置いたものを同じモジュールで読み戻すだけで、形は見ない
- 取込の後の回にだけ取ること・置き換わらなかった前のタイルを消すこと・上流が1つも出さなかった置き場を残すこと → `test_fetch_cli.py`
"""

import asyncio
import re

import httpx
import pytest

from app.batch.fetch_cli import fetch_sources
from app.batch.source_profile import load_source_profile
from app.domain.region import tile_bounds_lonlat
from app.infrastructure import dem_tile_store, road_centerline
from app.domain.gsi_tiles import DEM_PRODUCT_MAX_ZOOM, GSI_TILE_SIZE_PX
from tests.source_ingest import ingest_records, way_record

#: 道を置くz15のタイルT（東京）。x・yとも偶数なので、z14の親タイルの左上の4分の1に当たる。
ZOOM, X, Y = 15, 29100, 12902

#: 代役が200を返す製品。残りは404（その製品の区域外）を返す。
SERVED = {"dem5a", "dem"}

#: 配信元のPNG形式のURLの道（https://maps.gsi.go.jp/development/ichiran.html）。製品名に`_png`が付く。
PNG_PATH = re.compile(r"^/xyz/(?P<product>\w+)_png/(?P<z>\d+)/(?P<x>\d+)/(?P<y>\d+)\.png$")


def _body(product: str, zoom: int, x: int, y: int) -> bytes:
    """代役が返す本文。置き場は中身を読まないので、PNGである必要は無く、タイルごとに違えばよい。"""
    return f"{product}/{zoom}/{x}/{y}".encode()


def _pixel_center(r: int, c: int) -> tuple[float, float]:
    """Tの画素 (r, c) の中心の (経度, 緯度)。z23のタイル1枚がちょうどz15の1画素に当たる。"""
    b = tile_bounds_lonlat(ZOOM + 8, X * GSI_TILE_SIZE_PX + c, Y * GSI_TILE_SIZE_PX + r)
    return ((b.min_longitude + b.max_longitude) / 2, (b.min_latitude + b.max_latitude) / 2)


def _serve(respx_mock) -> list[tuple[str, int, int, int]]:
    """配信元の代役。PNG形式のURLにだけ答える（ほかのURLはrespxが落とす）。求められたタイルを返す。"""
    requested = []

    def respond(request: httpx.Request, product: str, z: str, x: str, y: str) -> httpx.Response:
        requested.append((product, int(z), int(x), int(y)))
        if product not in SERVED:
            return httpx.Response(404)
        return httpx.Response(200, content=_body(product, int(z), int(x), int(y)))

    respx_mock.get(path__regex=PNG_PATH).mock(side_effect=respond)
    return requested


@pytest.mark.asyncio(loop_scope="module")
async def test_only_the_tiles_a_road_passes_are_fetched_and_stored_per_product(
        app_on_test_database, derive_conn, dem_tile_root, respx_mock, caplog):
    """1つの製品が返しても他の製品を取りやめず、各製品を宣言したズームで取る。道はTの右端から半画素の内を通るので、右隣の
    タイルも取り、ほかの隣は取らない。z14ではTの右端が親タイルの中ほどなので、親の1枚だけを取る。1つの製品でも返せば、道の通らなく
    なった前のタイルは消える。どの製品も1枚も返さなければ（配信元の URL の変更・配信の終了）、失敗にせず警告して前のタイルを残す。"""
    profile = load_source_profile(None)
    await ingest_records("osm_way", [way_record(1, [_pixel_center(100, 250), _pixel_center(100, 255)], [10, 11])],
                         conn=derive_conn)
    stale = ("dem5a", ZOOM, X, Y + 1)
    dem_tile_store.write_tile(dem_tile_root, *stale, b"stale")
    requested = _serve(respx_mock)

    await asyncio.to_thread(fetch_sources, profile, ["dem"])

    road_tiles = {15: {(X, Y), (X + 1, Y)}, 14: {(X // 2, Y // 2)}}
    expected = {(product, zoom, x, y) for product, zoom in DEM_PRODUCT_MAX_ZOOM.items()
                for x, y in road_tiles[zoom]}
    assert sorted(requested) == sorted(expected)
    served = {tile for tile in expected if tile[0] in SERVED}
    assert {tile for tile in expected if dem_tile_store.is_stored(dem_tile_root, *tile)} == served
    assert {tile: dem_tile_store.read_tile(dem_tile_root, *tile) for tile in served} == {
        tile: _body(*tile) for tile in served}
    assert not dem_tile_store.is_stored(dem_tile_root, *stale)

    respx_mock.get(path__regex=PNG_PATH).mock(return_value=httpx.Response(404))
    caplog.set_level("WARNING", logger="ridecompass")
    await asyncio.to_thread(fetch_sources, profile, ["dem"])

    assert {tile: dem_tile_store.read_tile(dem_tile_root, *tile) for tile in served} == {
        tile: _body(*tile) for tile in served}
    assert any(record.levelname == "WARNING" and "source=dem" in record.getMessage() for record in caplog.records)



@pytest.mark.asyncio(loop_scope="module")
async def test_the_road_centerlines_are_fetched_only_around_structures(app_on_test_database, derive_conn, road_centerline_root, respx_mock,
                                                                       caplog):
    """道路中心線は、橋・トンネルの近くのタイルだけを取って置く。配信元に無いタイル（404）は置かない。線として読めないタイル（JSON として読めない・形が違う）の
    枚数は完了の行に出る（読み手はそのタイルを飛ばすので、増えると橋・トンネルの範囲が黙って縮む）。配信が終わって1枚も無くても
    失敗にせず、前に置いたタイルを残す（標高などの作り直しを毎週止めない）。"""
    await ingest_records("osm_way", [
        way_record(1, [_pixel_center(60, 60), _pixel_center(60, 64)], [10, 11], {"bridge": "yes"}),
        way_record(2, [_pixel_center(60, 190), _pixel_center(60, 194)], [20, 21]),
        way_record(3, [_pixel_center(190, 190), _pixel_center(190, 194)], [30, 31], {"tunnel": "yes"}),
        way_record(4, [_pixel_center(60, 200), _pixel_center(60, 204)], [40, 41], {"bridge": "yes"})], conn=derive_conn)
    west, southeast, east = (2 * X, 2 * Y), (2 * X + 1, 2 * Y + 1), (2 * X + 1, 2 * Y)
    bodies = {west: b'{"type": "FeatureCollection", "features": []}', east: b'{"type": "FeatureCollection", "features": [30.]}',
              southeast: b"{}"}
    requested = respx_mock.get(path__regex=r"^/xyz/experimental_rdcl/16/(?P<x>\d+)/(?P<y>\d+)\.geojson$").mock(
        side_effect=lambda request, x, y: httpx.Response(200, content=bodies[int(x), int(y)]) if (int(x), int(y)) in bodies
        else httpx.Response(404))
    caplog.set_level("INFO", logger="ridecompass.ingest.gsi_tile_fetch")

    await asyncio.to_thread(fetch_sources, load_source_profile(None), ["gsi_road"])

    assert {call.request.url.path for call in requested.calls} == {f"/{road_centerline.tile_url_path(*tile)}" for tile in (west, southeast, east)}
    placed = sorted(path.relative_to(road_centerline_root).as_posix() for path in road_centerline_root.rglob("*.*"))
    assert placed == sorted(f"{x}/{y}.geojson.gz" for x, y in bodies)
    assert any(record.message.startswith("完了 ") and "読めない 2 " in record.message for record in caplog.records)

    requested.mock(return_value=httpx.Response(404))
    await asyncio.to_thread(fetch_sources, load_source_profile(None), ["gsi_road"])
    assert sorted(path.relative_to(road_centerline_root).as_posix() for path in road_centerline_root.rglob("*.*")) == placed
