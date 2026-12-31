"""`infrastructure/jma_tile_interpolation.py`——配信元が持たないズームのタイルを、1段上のタイルから切り出す。

入口は`parent_tile`・`quadrant_of`（子のタイルの親と象限）と、`crop_and_upscale`（ラスタ）・
`crop_and_upscale_mvt`（ベクタ）。親のタイルは画像・ベクタタイルをテストの中で作る。

ここで見ないもの:
- どのズームを補間するか（`domain/jma_tile_specs.py: source_zoom_for_interpolation`）・パスの形の書き
  （要素・座標・拡張子） → `test_jma_tile_specs.py`。
  ここでは親と象限の関係だけを宣言にあるラスタ（降水ナウキャスト）のパスで見る
- 親を取りに行く・取れないときに上流へ回す段取り・ベクタのパスをベクタとして切り出すこと → `test_jma_tile_routes.py`
"""

import io

import mapbox_vector_tile
import numpy as np
import pytest
from hypothesis import given
from hypothesis import strategies as st
from PIL import Image
from shapely.geometry import LineString, Point, Polygon, shape

from app.domain.jma_tile_specs import jma_tile_path
from app.infrastructure.jma_tile_interpolation import crop_and_upscale, crop_and_upscale_mvt, parent_tile, quadrant_of
from app.infrastructure.jma_tile_paths import read_jma_tile_path
from tests.tile_images import encode

FRAME = "bosai/jmatile/data/nowc/20260101000000/none/20260101000500/surf"
EXTENT = 4096
HALF = EXTENT // 2
SIZE = 256


def raster(z: int, x: int, y: int) -> str:
    return f"{FRAME}/hrpns/{z}/{x}/{y}.png"


@given(z=st.integers(5, 12), data=st.data())
def test_the_parent_is_the_tile_one_zoom_up_whose_quadrant_covers_the_child(z, data):
    """親のタイルを象限で4つに割ると、そのうち1つがちょうど子のタイルに当たる。"""
    x = data.draw(st.integers(0, 2**z - 1))
    y = data.draw(st.integers(0, 2**z - 1))
    tile = read_jma_tile_path(raster(z, x, y))
    assert tile is not None

    parent = read_jma_tile_path(jma_tile_path(parent_tile(tile)))
    quadrant_x, quadrant_y = quadrant_of(tile)

    assert parent is not None
    assert parent.z == z - 1
    assert (2 * parent.x + quadrant_x, 2 * parent.y + quadrant_y) == (x, y)
    assert jma_tile_path(parent_tile(tile)).startswith(f"{FRAME}/hrpns/")


def pixels(content: bytes) -> np.ndarray:
    with Image.open(io.BytesIO(content)) as image:
        return np.asarray(image.convert("RGBA"))


@pytest.mark.parametrize("quadrant", [(1, 0), (0, 1)])
def test_a_raster_quadrant_is_doubled_pixel_for_pixel(quadrant):
    """凡例の色と1対1で読む画像なので、拡大で中間の色を作らない（1画素を2×2へ写すだけ）。
    象限は東西・南北それぞれの両側を通し、東西と南北を取り違えると落ちる組み合わせにする。"""
    rng = np.random.default_rng(0)
    parent = rng.integers(0, 256, size=(SIZE, SIZE, 4), dtype=np.uint8)
    left, top = quadrant[0] * SIZE // 2, quadrant[1] * SIZE // 2

    child = pixels(crop_and_upscale(encode(Image.fromarray(parent, "RGBA")), quadrant))

    part = parent[top : top + SIZE // 2, left : left + SIZE // 2]
    assert np.array_equal(child, part.repeat(2, axis=0).repeat(2, axis=1))


def mvt(*features, layer="flood", extent=EXTENT) -> bytes:
    """座標はy軸が上向き（MVTを解いた形と同じ）。"""
    return mapbox_vector_tile.encode(
        [{"name": layer, "features": list(features)}], per_layer_options={layer: {"extents": extent}}
    )


def feature(geometry, **properties):
    return {"geometry": geometry, "properties": properties}


def decoded(content: bytes) -> dict:
    return mapbox_vector_tile.decode(content)


@given(
    x=st.integers(40, HALF - 40) | st.integers(HALF + 40, EXTENT - 40),
    y=st.integers(40, HALF - 40) | st.integers(HALF + 40, EXTENT - 40),
)
def test_a_point_lands_only_in_the_quadrant_it_lies_in_at_twice_its_offset(x, y):
    """象限はタイルの行と同じく北が0。解いた座標はy軸が上向きなので、北の象限はyの大きい側にある。"""
    parent = mvt(feature(Point(x, y), level=3))
    lies_in = (int(x >= HALF), int(y < HALF))

    for quadrant in [(0, 0), (1, 0), (0, 1), (1, 1)]:
        child = crop_and_upscale_mvt(parent, quadrant)
        if quadrant != lies_in:
            assert child == b""
            continue
        left, bottom = quadrant[0] * HALF, (1 - quadrant[1]) * HALF
        [only] = decoded(child)["flood"]["features"]
        assert only["geometry"]["coordinates"] == [2 * (x - left), 2 * (y - bottom)]


def test_attributes_ids_and_the_extent_of_the_layer_are_carried_over():
    """危険度は地物の属性で塗るので、切り出しで落とすと色が消える。層が自分の広さを持つなら、その真ん中で切る。"""
    parent = mvt({**feature(Point(100, 400), level=4), "id": 7}, layer="small", extent=512)

    layer = decoded(crop_and_upscale_mvt(parent, (0, 0)))["small"]

    [only] = layer["features"]
    assert (only["properties"], only["id"], only["geometry"]["coordinates"], layer["extent"]) == (
        {"level": 4}, 7, [200, 288], 512)


def test_lines_and_polygons_crossing_into_the_next_quadrant_are_kept_a_little_past_the_edge_as_they_are():
    """線をちょうど縁で切ると、隣のタイルとの継ぎ目で途切れて見える。余白は縁の外へ短く残すだけにする。面は面のまま切る。"""
    parent = mvt(feature(LineString([(1000, 3000), (4000, 3000)]), name="line"),
                 feature(Polygon([(1000, 1000), (3000, 1000), (3000, 3000), (1000, 3000)]), name="area"))

    features = decoded(crop_and_upscale_mvt(parent, (0, 0)))["flood"]["features"]

    by_name = {f["properties"]["name"]: f["geometry"] for f in features}
    xs = [point[0] for point in by_name["line"]["coordinates"]]
    assert min(xs) == 2000
    assert EXTENT < max(xs) <= EXTENT * 1.05
    area = shape(by_name["area"])
    assert area.geom_type == "Polygon"
    west, south, east, north = area.bounds
    assert west == 2 * 1000 and east > EXTENT
    assert south < 0 and north == 2 * (3000 - HALF)


def test_a_line_keeps_only_its_line_parts_when_it_also_touches_the_edge_at_a_point():
    """縁に1点だけ触れる線は、切り出すと線と点が混ざる。点は線の層で描けないので落とす。"""
    margin = EXTENT // 128
    touch = (HALF + margin, 3000)
    line = LineString([(100, 3000), (100, 1000), (3000, 1000), touch, (3000, 3500)])
    only_touching = LineString([(3000, 1000), touch, (3000, 3500)])
    parent = mvt(feature(line, name="crossing"), feature(only_touching, name="touching"))

    features = decoded(crop_and_upscale_mvt(parent, (0, 0)))["flood"]["features"]

    assert [(f["properties"]["name"], f["geometry"]["type"]) for f in features] == [("crossing", "LineString")]


@pytest.mark.parametrize(
    "line",
    [
        LineString([(100, 3000), (100, 1000), (1500, 1000), (1500, 3000)]),
        # 割れたうえで縁に1点だけ触れると、切り出しは線2本と点の混ざったものになる。
        LineString([(100, 3000), (100, 1000), (1500, 1000), (1500, 3000), (2500, 3000), (HALF + EXTENT // 128, 3500), (2500, 3800)]),
    ],
)
def test_a_line_split_into_several_pieces_keeps_every_piece(line):
    parent = mvt(feature(line))

    [piece] = decoded(crop_and_upscale_mvt(parent, (0, 0)))["flood"]["features"]

    assert piece["geometry"]["type"] == "MultiLineString"
    assert len(piece["geometry"]["coordinates"]) == 2
