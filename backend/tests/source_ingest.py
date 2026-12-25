"""生データ（`source_features`・`source_runs`）を、取込の入口（`app/batch/ingest.py: ingest_source`）から入れる足場。

生データを読む側（派生の段・取り込んだ範囲・タイル）のテストは、本番と同じく取込を通った生データから始める
（.claude/rules/testing-backend.md パターン8）。表へ直接書くと、取込では作れない行（成功なのに終わった時刻の無いrun等）が
でき、取込の側が変わってもテストは気づかない。

差し替えるのはアダプタ（外部の形を開いて1件ずつ返す部分）だけで、テストが渡した1件ずつをそのまま返す。
runの記録・パーティション・入れ替えは本物を通す。外部の形の読み方は各アダプタのテスト（例: `test_npa_honhyo.py`）が見る。

入れ直すと、そのソースの行は丸ごと入れ替わり、新しいrunになる（本番の取り直しと同じ）。行を変えたいテストは、
変えた後の全行を渡して入れ直す。失敗したrunは、途中で例外を投げる`records`（`interrupted`）を渡して作る。
"""

from collections.abc import AsyncIterator, Callable, Iterable, Iterator, Sequence
from dataclasses import replace
from typing import Any

import asyncpg
import numpy as np
import shapely
from PIL import Image
from shapely.geometry import LineString, Point, Polygon

from app.batch import derive_cli, derive_counts, derive_elevation, derive_nodes
from app.batch.ingest import ADAPTERS, AdapterInputs, RegisteredAdapter, SourceRecord, ingest_source
from app.batch.source_adapters.osm_pbf import way_payload
from app.batch.source_adapters.raster_wkb import tile_bbox_wkb
from app.domain.address_area import standardize_address
from app.batch.source_profile import NoFields, SourceProfile, SourceSpec, Target, load_source_profile
from app.domain.region import BoundingBox, tile_bounds_lonlat, tiles_covering_bbox
from app.domain.tuning import (
    STOP_CLUSTER_DISTANCE_ID,
)
from app.infrastructure import dem_tile_store
from app.domain.gsi_tiles import GSI_TILE_SIZE_PX
from app.domain.traffic_regulation import RegulationKind, RegulationShape
from app.infrastructure.jartic_regulation_source import REGULATION_KIND_CODES, REGULATION_SHAPE_CODES, jartic_approach_wkb
from app.infrastructure.source_models import WAY_KIND_TAG
from tests.conftest import raw_connection
from tests.tile_images import encode
from tests.tuning_fixture import TUNING

#: テストが渡した行を返すアダプタの名前。取込の間だけ`ADAPTERS`に置く。
_ADAPTER = "given_records"

def no_files(spec: SourceSpec, profile: SourceProfile) -> AdapterInputs:
    """ファイルを読まないアダプタの入力（アダプタの`inputs`）。"""
    return AdapterInputs(files=())


def way_record(way_id: int, points: Sequence[tuple[float, float]], node_ids: Sequence[int],
               tags: dict[str, str] | None = None) -> SourceRecord:
    """道（`osm_way`）の1件。`points`は頂点の (経度, 緯度) の列で、`node_ids`と1対1に対応する。

    道は種別を持たないと表に入らない。`tags`が種別を書かなければ、階級の付かない種別（自転車道）を補う。
    """
    return SourceRecord(natural_key=str(way_id), geom_wkb=shapely.to_wkb(LineString(points)),
                        attrs={WAY_KIND_TAG: "cycleway", **(tags or {})}, payload=way_payload(node_ids))


#: 道の見本を置く基準の点（経度, 緯度）と、ノードの間隔（度。約100m）。
WAY_ORIGIN = (139.70, 35.68)
WAY_STEP = 0.001


def zigzag_point(node_id: int, origin: tuple[float, float] = WAY_ORIGIN, step: float = WAY_STEP) -> tuple[float, float]:
    """道の見本のノード`node_id`の (経度, 緯度)。`origin`から東へ`step`ずつ進み、奇数のノードは`step`だけ北へずらす
    （道の区間が一直線に並ばず、方位が区間ごとに変わる）。"""
    return (origin[0] + step * node_id, origin[1] + step * (node_id % 2))


def zigzag_way_record(way_id: int, node_ids: Sequence[int], tags: dict[str, str] | None = None, *,
                      origin: tuple[float, float] = WAY_ORIGIN, step: float = WAY_STEP) -> SourceRecord:
    """ノードを`zigzag_point`に置いた道1本。同じノードidは、どの道でも同じ位置になる。"""
    return way_record(way_id, [zigzag_point(n, origin, step) for n in node_ids], node_ids, tags)


def parallel_way_record(way_id: int, tags: dict[str, str] | None = None) -> SourceRecord:
    """東西に`WAY_STEP`の長さの道1本。`way_id`ごとに`WAY_STEP`ずつ北へずらすので、道どうしは交わらない。
    ノードは`way_id * 10`と`way_id * 10 + 1`。"""
    lon, lat = WAY_ORIGIN[0], WAY_ORIGIN[1] + WAY_STEP * way_id
    return way_record(way_id, [(lon, lat), (lon + WAY_STEP, lat)], [way_id * 10, way_id * 10 + 1], tags)


def point_record(key: int | str, lon: float, lat: float,
                 attrs: dict[str, Any] | None = None) -> SourceRecord:
    """点のソース（`osm_node`・`accident`）の1件。"""
    return SourceRecord(natural_key=str(key), geom_wkb=shapely.to_wkb(Point(lon, lat)),
                        attrs=attrs or {})


def overture_place_record(key: int | str, lon: float, lat: float, name: str,
                          hierarchy: Sequence[str] = ("food_and_drink", "cafe"),
                          address: dict[str, str | None] | None = None) -> SourceRecord:
    """Overture の地点（`overture_place`）の1件。`hierarchy`は分類の階層（既定は群「食べる・飲む」に入る分類）、`address`は
    最初の住所（`freeform`・`locality`・`region`。省くと住所を持たない）。"""
    return point_record(key, lon, lat, {
        "names": {"primary": name}, "confidence": 0.75,
        "brand": {"names": {"primary": None}}, "taxonomy": {"hierarchy": list(hierarchy)},
        "addresses": None if address is None else [address]})


def accident_record(key: int | str, lon: float, lat: float, *, party_a: str = "03", party_b: str = "03",
                    fatal: bool = False, year: int | None = None) -> SourceRecord:
    """事故（`accident`、本票の列名）の1件。`party_a`・`party_b`は当事者種別のコード（既定は自転車ではない種別）、
    `year`を省くと発生年の列を持たない。"""
    attrs = {"当事者種別（当事者A）": party_a, "当事者種別（当事者B）": party_b, "死者数": "001" if fatal else "000"}
    if year is not None:
        attrs["発生日時　　年"] = str(year)
    return point_record(key, lon, lat, attrs)


def interrupted(*records: SourceRecord) -> Iterator[SourceRecord]:
    """`records`を返したあと、配信元が途中で切れたとして`OSError`を投げる取込の行。失敗したrunを作るのに渡す。"""
    yield from records
    raise OSError("配信元が途中で切れた")


def _abr_place(lon: float, lat: float) -> dict[str, str]:
    """`abr`の各段に共通の、代表点と廃止日の列。"""
    return {"ablt_date": "", "rep_lon": str(lon), "rep_lat": str(lat), "rep_srid": "EPSG:6668"}


def abr_prefecture_record(code: str, name: str, lon: float, lat: float) -> SourceRecord:
    """住所の生データ（`abr`）の都道府県1件。列は取込のアダプタ（`source_adapters/abr.py`）が入れる配布の列の名前。
    住所の区画の派生の段は`abr`の取込が無いと止まるので、派生を最初から流すテストは少なくともこれを取り込む。"""
    return point_record(code, lon, lat, {"lg_code": code, "pref": name, **_abr_place(lon, lat)})


def abr_city_record(code: str, prefecture: str, city: str, lon: float, lat: float, *, ward: str = "",
                    county: str = "") -> SourceRecord:
    """住所の生データ（`abr`）の市区町村1件（政令市の区は`ward`を持つ行）。"""
    return point_record(code, lon, lat, {"lg_code": code, "pref": prefecture, "county": county, "city": city,
                                         "ward": ward, **_abr_place(lon, lat)})


def abr_town_record(code: str, town_id: str, town_type: str, city: tuple[str, str, str], lon: float, lat: float, *,
                    oaza: str = "", chome: str = "", koaza: str = "") -> SourceRecord:
    """住所の生データ（`abr`）の町字1件。`code`は属す市区町村（区）のコード、`city`はその (都道府県, 市, 区) の名前。"""
    prefecture, city_name, ward = city
    return point_record(f"{code}:{town_id}", lon, lat, {
        "lg_code": code, "machiaza_id": town_id, "machiaza_type": town_type, "pref": prefecture, "county": "",
        "city": city_name, "ward": ward, "oaza_cho": oaza, "chome": chome,
        "chome_number": standardize_address(chome).rstrip("-"), "koaza": koaza, "rsdt_addr_flg": "0",
        **_abr_place(lon, lat)})


def abr_block_record(town: SourceRecord, block_id: str, number: str, lon: float, lat: float) -> SourceRecord:
    """住所の生データ（`abr`）の住居表示の街区1件。`town`は属す町字（`abr_town_record`）、`number`は街区符号。"""
    code, town_id = town.attrs["lg_code"], town.attrs["machiaza_id"]
    return point_record(f"{code}:{town_id}:{block_id}", lon, lat, {
        "lg_code": code, "machiaza_id": town_id, "blk_id": block_id, "city": town.attrs["city"],
        "ward": town.attrs["ward"], "oaza_cho": town.attrs["oaza_cho"], "chome": town.attrs["chome"],
        "koaza": town.attrs["koaza"], "blk_num": number, "rsdt_addr_flg": "1", **_abr_place(lon, lat)})


def isj_block_record(prefecture: str, city: str, oaza: str, number: str, lon: float, lat: float, *,
                     koaza: str = "", residential: bool = False) -> SourceRecord:
    """街区レベル位置参照情報（`isj_block`）の1件。名前は配布の書き方（市区町村は郡・政令市の区を含む）。"""
    attrs = {"都道府県名": prefecture, "市区町村名": city, "大字・丁目名": oaza, "小字・通称名": koaza,
             "街区符号・地番": number, "緯度": str(lat), "経度": str(lon), "住居表示フラグ": "1" if residential else "0",
             "代表フラグ": "1", "更新前履歴フラグ": "0", "更新後履歴フラグ": "0"}
    return SourceRecord(natural_key="|".join([prefecture, city, oaza, koaza, number]),
                        geom_wkb=shapely.to_wkb(Point(lon, lat)), attrs=attrs)


def estat_small_area_record(key_code: str, city: str, name: str, ring: Sequence[tuple[float, float]]) -> SourceRecord:
    """小地域の境界（`estat_small_area`）の1件。`key_code`は都道府県2桁・市区町村3桁・町丁・字等6桁、`city`と`name`は
    市区町村と町丁・字等の名前（配布の書き方。政令市は市と区をつなぐ）、`ring`は多角形の外周の (経度, 緯度) の列。"""
    return SourceRecord(
        natural_key=key_code, geom_wkb=shapely.to_wkb(Polygon(ring)),
        attrs={"KEY_CODE": key_code, "PREF": key_code[:2], "CITY": key_code[2:5], "S_AREA": key_code[5:],
               "CITY_NAME": city, "S_NAME": name, "HCODE": 8101})


def tile_record(key: str, zoom: int, x: int, y: int, rast: bytes,
                attrs: dict[str, Any]) -> SourceRecord:
    """面のソース（例: `lulc`）のタイル1枚。"""
    return SourceRecord(natural_key=key, geom_wkb=tile_bbox_wkb(zoom, x, y), attrs=attrs, rast=rast)


def gsi_dem_png(meters: Sequence[Sequence[float | None]]) -> bytes:
    """標高（m。Noneは欠測）の格子を、配信元のPNG形式の1枚にする。配信元の仕様
    （https://maps.gsi.go.jp/development/demtile.html）: x = 2^16·R + 2^8·G + B、x < 2^23 なら x·0.01m、
    x = 2^23 は欠測（(R, G, B) = (128, 0, 0)）、x > 2^23 なら (x − 2^24)·0.01m。"""
    x = np.array([[1 << 23 if v is None else round(v * 100) % (1 << 24) for v in row] for row in meters],
                 dtype=np.int64)
    rgb = np.stack([(x >> 16) & 0xFF, (x >> 8) & 0xFF, x & 0xFF], axis=-1).astype(np.uint8)
    return encode(Image.fromarray(rgb, mode="RGB"))


def store_dem_tiles(product: str, zoom: int, bbox: BoundingBox,
                    elevation: Callable[[float, float], float | None]) -> None:
    """標高の置き場（`dem_tile_store.TILE_ROOT`。テストは`backend/tests/conftest.py: dem_tile_root`で移してから呼ぶ）へ、`product`の、`bbox`を覆う
    ズーム`zoom`のタイルを配信元のPNG形式で置く。画素の値は、画素の中心の (経度, 緯度) を`elevation`へ渡して決める（Noneは欠測）。"""
    size = GSI_TILE_SIZE_PX
    for x, y in tiles_covering_bbox(bbox, zoom):
        # z+8のタイル1枚が、ちょうどzのタイルの1画素に当たる。
        centers = [tile_bounds_lonlat(zoom + 8, x * size + i, y * size + i) for i in range(size)]
        lons = [(c.min_longitude + c.max_longitude) / 2 for c in centers]
        lats = [(c.min_latitude + c.max_latitude) / 2 for c in centers]
        dem_tile_store.write_tile(dem_tile_store.TILE_ROOT, product, zoom, x, y,
                                  gsi_dem_png([[elevation(lon, lat) for lon in lons] for lat in lats]))


async def derive_nodes_at_default_radius(conn: asyncpg.Connection) -> None:
    """ノードの派生の段を、信号の交差点へ点を入れる半径と信号の点をまとめる距離をテストの較正値にして流す。"""
    await derive_nodes.derive(conn, signal_radius_m=TUNING["signal.match_radius_m"],
                              cluster_distance_m=TUNING[STOP_CLUSTER_DISTANCE_ID])


def stage_tuning(name: str, **overrides: float) -> dict[str, float]:
    """派生の段`name`（`batch/derive_cli.py: STAGES`）の`derive`へ渡す較正値の引数を、テストの較正値で（`overrides`はその値）。"""
    [stage] = [stage for stage in derive_cli.STAGES if stage.name == name]
    return {argument: TUNING[param] for argument, param in stage.tuning.items()} | overrides


async def derive_elevation_at_default_step(conn: asyncpg.Connection, **tuning: float) -> None:
    """標高の派生の段を、テストの較正値（`tuning`で渡したものはその値）で流す。"""
    await derive_elevation.derive(conn, **stage_tuning("elevation", **tuning))


async def derive_counts_at_default_tuning(conn: asyncpg.Connection, **tuning: float) -> None:
    """数の派生の段を、テストの較正値（`tuning`で渡したものはその値）で流す。"""
    await derive_counts.derive(conn, **{
        "cluster_distance_m": TUNING[STOP_CLUSTER_DISTANCE_ID],
        **tuning,
    })


#: 範囲の宣言の形（(min_lat, min_lon, max_lat, max_lon)）か、同じ範囲の`BoundingBox`。
Area = tuple[float, float, float, float] | BoundingBox


def profile_within(bbox: Area) -> SourceProfile:
    """本物の宣言のまま、全ソースの対象範囲だけを`bbox`にしたもの。"""
    if isinstance(bbox, BoundingBox):
        bbox = (bbox.min_latitude, bbox.min_longitude, bbox.max_latitude, bbox.max_longitude)
    return replace(load_source_profile(None), target=Target(bbox=bbox))


def _profile(source: str, bbox: Area | None) -> SourceProfile:
    """本物の宣言のまま、`source`のアダプタだけを差し替えたもの。runにはそのソースの本物の絞り込みが残る。"""
    profile = load_source_profile(None) if bbox is None else profile_within(bbox)
    spec: SourceSpec = replace(profile.source(source), adapter=_ADAPTER)
    return replace(profile, sources=tuple(spec if s.name == source else s for s in profile.sources))


async def ingest_records(source: str, records: Iterable[SourceRecord], *,
                         conn: asyncpg.Connection | None = None,
                         bbox: Area | None = None,
                         origin: dict[str, Any] | None = None) -> int:
    """`records`を`source`の生データとして取り込み、`run_id`を返す。

    `conn`はトランザクションの外の接続（取込の入口の求め）。渡さなければ自分で開いて閉じる——SQLAlchemyの
    セッションで書くテストは、取込を先に済ませてからセッションで読み書きする。`bbox`は取込の範囲の宣言で、
    省けば本物の宣言の範囲。`origin`は取込が素性（`source_runs.origin`）へ足す、取得が記録したもの（例: 事故の年`years`）。
    """
    async def read(spec: SourceSpec, profile: SourceProfile, inputs: AdapterInputs,
                   run_origin: dict[str, Any]) -> AsyncIterator[SourceRecord]:
        run_origin.update(origin or {})
        for record in records:
            yield record

    if conn is None:
        async with raw_connection() as connection:
            return await ingest_records(source, records, conn=connection, bbox=bbox, origin=origin)
    ADAPTERS[_ADAPTER] = RegisteredAdapter(read=read, rows=NoFields, grid=NoFields, inputs=no_files)
    try:
        return await ingest_source(conn, _profile(source, bbox), source)
    finally:
        del ADAPTERS[_ADAPTER]


def jartic_regulation(key: str, shape: shapely.Geometry, kind: RegulationKind, prefecture: str, *, code: str | None = None,
                      **attrs: str) -> SourceRecord:
    """JARTIC の交通規制1件。`code`は種類の代わりに共通規制種別コードで書くとき、`attrs`は配布の列のうち値を持つもの（ほかは空）。"""
    shape_kind = (RegulationShape.AREA if isinstance(shape, Polygon) else RegulationShape.POINT if isinstance(shape, Point)
                  else RegulationShape.LINE)
    row = {"共通規制種別コード": code or next(c for c, known in REGULATION_KIND_CODES.items() if known is kind),
           "点・線・面コード": next(c for c, known in REGULATION_SHAPE_CODES.items() if known is shape_kind),
           "都道府県コード": prefecture, **attrs}
    return SourceRecord(natural_key=key, geom_wkb=shapely.to_wkb(shape), attrs=row, payload=jartic_approach_wkb(row))
