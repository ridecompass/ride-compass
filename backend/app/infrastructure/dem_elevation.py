"""地点の標高を、置き場の標高タイル（地理院の PNG。`infrastructure/dem_tile_store.py`）から引く。

点の標高は、まわりの4画素の双線形補間で引く。**値は画素の中心にあるとみなす**（GraphHopper の
`core/src/main/java/com/graphhopper/reader/dem/HeightTile.java`の`interpolate`の分岐と同じ置き方）。最寄りの1画素で引くと、
5m おきの点が画素の境をまたぐたびに値が段で変わり、平らな道に偽の起伏が出る。**4画素はズームの全体の画素の番地で決めてから
タイルへ割る**ので、タイルの端の点は隣のタイルの画素を読み、タイルの境で値が段にならない。

同じ地点に複数の製品のタイルがありうる。**どの製品の値を採るかは点ごとに決める**——配信元の定める精度の順
（`domain/gsi_tiles.py: PRODUCT_PRIORITY`）に見て、4画素のどれかに値のある最初の製品を採る。4画素のうち値の無い画素
（その製品の範囲の外・欠測・置き場に無いタイル）は外し、値のある画素だけで重みを付け直す——外さずに下の製品で埋めると、精度の
違う製品の値が1点の中で混ざる。どの製品にも値が無い点は欠測のまま残る。上の製品に値のある点は、下の製品のタイルを読まない。
"""

import io
import struct

import asyncpg
import numpy as np
from numpy.typing import NDArray

from app.domain.gsi_tiles import DEM_PRODUCT_MAX_ZOOM, PRODUCT_PRIORITY
from app.domain.region import MAX_MERCATOR_LATITUDE, tile_position
from app.infrastructure import dem_tile_store
from app.infrastructure.gsi_dem_png import read_gsi_dem_png

#: 1枚の一辺の画素数。配信元の仕様（https://maps.gsi.go.jp/development/demtile.html）。
DEM_TILE_SIZE = 256
#: 配信元の値の単位（m）の逆数。0.01m 単位の整数を m へ戻す。
_UNITS_PER_M = 100.0


def _tile_elevations(product: str, zoom: int, x: int, y: int) -> NDArray[np.float64] | None:
    """置き場のタイル1枚の画素の標高（m。値の無い画素は NaN）。置き場に無ければ None。"""
    root = dem_tile_store.TILE_ROOT
    if not dem_tile_store.is_stored(root, product, zoom, x, y):
        return None
    signed, missing = read_gsi_dem_png(dem_tile_store.read_tile(root, product, zoom, x, y))
    return np.where(missing, np.nan, signed / _UNITS_PER_M)


def _bilinear(product: str, zoom: int, lon: NDArray[np.float64], lat: NDArray[np.float64]) -> NDArray[np.float64]:
    """点の標高を製品`product`のタイルだけで引く（値が無ければ NaN）。"""
    fx, fy = tile_position(lon, lat, zoom)
    gx, gy = fx * DEM_TILE_SIZE - 0.5, fy * DEM_TILE_SIZE - 0.5
    x0, y0 = np.floor(gx), np.floor(gy)
    rx, ry = gx - x0, gy - y0
    corners = [(dx, dy) for dy in (0, 1) for dx in (0, 1)]
    px = np.stack([x0 + dx for dx, _ in corners]).astype(np.int64)
    py = np.stack([y0 + dy for _, dy in corners]).astype(np.int64)
    w = np.stack([(rx if dx else 1 - rx) * (ry if dy else 1 - ry) for dx, dy in corners])
    tx, ty = px // DEM_TILE_SIZE, py // DEM_TILE_SIZE
    values = np.full(w.shape, np.nan)
    used = np.flatnonzero(w > 0)
    # 列と行を1つの数にまとめて、画素をタイルごとに分ける（行は 2**31 より小さい）。
    _, first, inverse = np.unique((tx.flat[used] << 32) + ty.flat[used], return_index=True, return_inverse=True)
    order = np.argsort(inverse, kind="stable")
    for i, at in zip(first, np.split(used[order], np.cumsum(np.bincount(inverse))[:-1])):
        x, y = int(tx.flat[used[i]]), int(ty.flat[used[i]])
        grid = _tile_elevations(product, zoom, x, y)
        if grid is not None:
            values.flat[at] = grid[py.flat[at] - y * DEM_TILE_SIZE, px.flat[at] - x * DEM_TILE_SIZE]
    present = ~np.isnan(values)
    weight = np.where(present, w, 0.0).sum(axis=0)
    total = np.where(present, w * values, 0.0).sum(axis=0)
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(weight > 0, total / weight, np.nan)


def elevations_at(lon: NDArray[np.float64], lat: NDArray[np.float64]) -> tuple[NDArray[np.float64], dict[str, int]]:
    """点（経度・緯度の配列）の標高（m。値が無ければ NaN）と、製品ごとに値を付けた点の数。緯度は Web Mercator の限界の内側にあること。"""
    elevations = np.full(len(lon), np.nan)
    filled = {}
    for product in PRODUCT_PRIORITY:
        remaining = np.flatnonzero(np.isnan(elevations))
        if not len(remaining):
            filled[product] = 0
            continue
        got = _bilinear(product, DEM_PRODUCT_MAX_ZOOM[product], lon[remaining], lat[remaining])
        elevations[remaining] = got
        filled[product] = int(np.count_nonzero(~np.isnan(got)))
    return elevations, filled


#: PostgreSQL の`COPY ... (FORMAT binary)`の頭（署名・旗・拡張の長さ）と終わり（https://www.postgresql.org/docs/current/sql-copy.html
#: の「Binary Format」）。
_COPY_HEADER = b"PGCOPY\n\xff\r\n\x00" + struct.pack(">ii", 0, 0)
_COPY_TRAILER = struct.pack(">h", -1)
#: 点の行（`vid` bigint・`lon` float8・`lat` float8。値の無い欄は無い）と、標高の行（`vid` bigint・`elev` float8）。
_POINT_ROW = np.dtype([("n", ">i2"), ("lv", ">i4"), ("vid", ">i8"), ("lx", ">i4"), ("lon", ">f8"), ("ly", ">i4"), ("lat", ">f8")])
_ELEVATION_ROW = np.dtype([("n", ">i2"), ("lv", ">i4"), ("vid", ">i8"), ("le", ">i4"), ("elev", ">f8")])


async def fill_elevations(conn: asyncpg.Connection, points: str, elevations: str) -> dict[str, int]:
    """表`points`（列`vid`・`lon`・`lat`。どれも値がある）の点の標高を引いて、一時の表`elevations`（列`vid`が主キー・`elev`）を
    空けて入れる。値のある点だけが行を持つ。製品ごとに入れた行の数を返す。表は取引の終わりに消える一時の表として作るので、取引の中で呼ぶ。

    点と標高は二進の`COPY`で運ぶ——行を Python の値にすると、塊の点の数（数百万）だけの値がメモリに載る。

    **表は、同じ取引の中では消さずに`TRUNCATE`で空けて使い回す**——取引の中で消した表のファイルは取引の終わりまでディスクに
    残るので、同じ取引で何度も呼ぶと、呼んだ分の表がディスクに積もる。同じ取引で作った表の`TRUNCATE`は、ファイルをその場で縮める。"""
    await conn.execute(f"CREATE TEMP TABLE IF NOT EXISTS {elevations} (vid bigint PRIMARY KEY, elev double precision) ON COMMIT DROP")
    await conn.execute(f"TRUNCATE {elevations}")
    copied = io.BytesIO()
    await conn.copy_from_query(f"SELECT vid, lon::float8, lat::float8 FROM {points}", output=copied, format="binary")
    body = copied.getbuffer()[len(_COPY_HEADER):-len(_COPY_TRAILER)]
    rows = np.frombuffer(body, dtype=_POINT_ROW)
    elevation, filled = elevations_at(rows["lon"].astype(np.float64), rows["lat"].astype(np.float64))
    present = ~np.isnan(elevation)
    out = np.empty(int(present.sum()), dtype=_ELEVATION_ROW)
    out["n"], out["lv"], out["le"] = 2, 8, 8
    out["vid"], out["elev"] = rows["vid"][present], elevation[present]
    await conn.copy_to_table(elevations, source=io.BytesIO(_COPY_HEADER + out.tobytes() + _COPY_TRAILER),
                             columns=["vid", "elev"], format="binary")
    await conn.execute(f"ANALYZE {elevations}")
    return filled


def ground_elevations_m(lat_lon: list[tuple[float, float]]) -> list[float | None]:
    """地点（緯度, 経度）ごとの地形の標高（m。置き場のタイルの外・まわりの画素に値の無い点は None）を、渡した順に。地図の投影
    （Web Mercator）の範囲の外の点はタイルの番地を出せない（端末が誤った位置を送りうる）ので、値の無い点にする。"""
    lat = np.array([p[0] for p in lat_lon], dtype=np.float64)
    lon = np.array([p[1] for p in lat_lon], dtype=np.float64)
    inside = np.abs(lat) < MAX_MERCATOR_LATITUDE
    elevations = np.full(len(lat_lon), np.nan)
    elevations[inside] = elevations_at(lon[inside], lat[inside])[0]
    return [None if np.isnan(e) else float(e) for e in elevations]
