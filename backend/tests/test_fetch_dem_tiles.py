"""標高タイルの取得（アダプタ`gsi_dem_tile`の取得）。

入口は取得の入口（`app/batch/fetch_cli.py: fetch_sources`）。道はテストDBへ取込の入口から入れ、配信元はrespxの経路の代役に、
置き場は一時ディレクトリに差し替える。取る製品とズームは本物のプロファイルの宣言から導く。
見るのは、取り込んだ道が通るタイル（道から1画素の内に掛かる隣のタイルを含む）だけを、宣言した製品ごとにPNG形式のURLから取り、
返ったものをタイルごとに置いて404は置かないこと。道の通らないタイルを取ると、公共の配信元へ範囲の全タイルぶんを求め、
置き場が道の無い山や海のタイルで埋まる。隣のタイルを取らないと、タイルの端の点が隣の画素を読めず、境で値が段になる。

ここで見ないもの:
- 置き場のパスの形（`app/infrastructure/dem_tile_store.py`）→ 置いたものを同じモジュールで読み戻すだけで、形は見ない
- 取込の後の回にだけ取ること・置き換わらなかった前のタイルを消すこと → `test_fetch_cli.py`
"""

import asyncio
import re

import httpx
import pytest

from app.batch.common import FetchError
from app.batch.fetch_cli import fetch_sources
from app.batch.source_adapters.gsi_dem_tile import DemGrid
from app.batch.source_profile import SourceProfileError, load_source_profile
from app.domain.region import tile_bounds_lonlat
from app.infrastructure import dem_tile_store, road_centerline
from app.domain.gsi_tiles import GSI_TILE_SIZE_PX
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
        app_on_test_database, derive_conn, dem_tile_root, respx_mock):
    """1つの製品が返しても他の製品を取りやめず、各製品を宣言したズームで取る。道はTの右端から半画素の内を通るので、右隣の
    タイルも取り、ほかの隣は取らない。z14ではTの右端が親タイルの中ほどなので、親の1枚だけを取る。"""
    profile = load_source_profile(None)
    await ingest_records("osm_way", [way_record(1, [_pixel_center(100, 250), _pixel_center(100, 255)], [10, 11])],
                         conn=derive_conn)
    requested = _serve(respx_mock)

    await asyncio.to_thread(fetch_sources, profile, ["dem"])

    road_tiles = {15: {(X, Y), (X + 1, Y)}, 14: {(X // 2, Y // 2)}}
    expected = {(product, zoom, x, y) for product, zoom in profile.source("dem").grid.products.items()
                for x, y in road_tiles[zoom]}
    assert sorted(requested) == sorted(expected)
    served = {tile for tile in expected if tile[0] in SERVED}
    assert {tile for tile in expected if dem_tile_store.is_stored(dem_tile_root, *tile)} == served
    assert {tile: dem_tile_store.read_tile(dem_tile_root, *tile) for tile in served} == {
        tile: _body(*tile) for tile in served}


@pytest.mark.parametrize("products", [{"dem5a": 14}, {"dem1a": 17}], ids=["配信元の最大と違うズーム", "知らない製品"])
def test_a_grid_that_does_not_match_the_published_products_is_refused(products):
    """取る製品は配信元の製品の並び（地図の陰影と道の標高が同じ順で画素を埋める）から選び、ズームは配信元が公表する最大の
    ズームにする——違うズームで取ると、地図の陰影が読むタイルと道の標高のタイルがずれる。取得を始める前に止める。"""
    with pytest.raises(SourceProfileError):
        DemGrid(products=products)


@pytest.mark.asyncio(loop_scope="module")
async def test_the_road_centerlines_are_fetched_only_around_structures(app_on_test_database, derive_conn, road_centerline_root, respx_mock):
    """道路中心線は、橋・トンネルの近くのタイルだけを取って置く。配信元に無いタイル（404）は置かない。配信が終わって1枚も無ければ
    失敗にし、前に置いたタイルを残す。"""
    await ingest_records("osm_way", [
        way_record(1, [_pixel_center(60, 60), _pixel_center(60, 64)], [10, 11], {"bridge": "yes"}),
        way_record(2, [_pixel_center(60, 190), _pixel_center(60, 194)], [20, 21]),
        way_record(3, [_pixel_center(190, 190), _pixel_center(190, 194)], [30, 31], {"tunnel": "yes"})], conn=derive_conn)
    west, southeast = (2 * X, 2 * Y), (2 * X + 1, 2 * Y + 1)
    requested = respx_mock.get(path__regex=r"^/xyz/experimental_rdcl/16/\d+/\d+\.geojson$").mock(
        side_effect=lambda request: httpx.Response(200, content=b"{}") if f"/{west[0]}/{west[1]}." in request.url.path else httpx.Response(404))

    await asyncio.to_thread(fetch_sources, load_source_profile(None), ["gsi_road"])

    assert {call.request.url.path for call in requested.calls} == {f"/{road_centerline.tile_url_path(*tile)}" for tile in (west, southeast)}
    assert [path.relative_to(road_centerline_root).as_posix() for path in road_centerline_root.rglob("*.*")] == [f"{west[0]}/{west[1]}.geojson.gz"]

    requested.mock(return_value=httpx.Response(404))
    with pytest.raises(FetchError):
        await asyncio.to_thread(fetch_sources, load_source_profile(None), ["gsi_road"])
    assert [*road_centerline_root.rglob("*.geojson.gz")]
