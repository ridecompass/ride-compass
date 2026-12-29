"""Road Graph・材料の読み出し（PostGIS）。

**読み取り専用**。書き込むのは`app/batch/`の取込（`ingest_cli.py`）と派生
（`derive_cli.py`）だけで、web側は作らない。取込の範囲が決まっているぶん、ここには
「無ければ作る」経路が無い。

区間（`road_edges`）は向きを持たない1本1行で、有向の枝は探索がメモリ上で組む。DBへ
向きを伝えるのは`(osm_way_id, segment_index, forward)`の3つ組で、向きで変わる値
（方位・標高）はSQLが入れ替え・符号反転して返す。

材料の値の求め方は`domain/material_sql.py`と`domain/material_catalog.py`が持つ。ここは
式が前提にする別名（`w`/`re`/`em`/`wm`）のFROM句を組み立てるだけで、式を書かない。
"""

import json
import logging
from collections.abc import AsyncIterator, Mapping, Sequence
from itertools import chain

import numpy as np
from sqlalchemy import Row, TextClause, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.domain.attributes import CategoricalColumn, EdgeMaterialArrays
from app.domain.elevation_profile import along_fractions
from app.domain.geo import bearing_sql, midpoint_sql
from app.domain.hard_spots import DISMOUNT_POINTS
from app.domain.material_catalog import (
    MATERIAL_CATALOG,
    material_array_columns,
    material_value_sql,
)
from app.domain.region import BoundingBox
from app.domain.regulation_notes import regulation_note
from app.domain.regulation_reference import ReferenceHit
from app.domain.road_network import edge_key
from app.domain.road_network_build import HIT_BOTH_WAYS, TURN_COLUMNS, NetworkRegulations, ReferenceRegulations
from app.domain.search_graph import EDGE_VALUE_DTYPE
from app.domain.traffic import stop_kind_bit_sql
from app.domain.traffic_regulation import (
    REGULATION_KINDS,
    SLOT_FIELDS,
    RegulationKind,
    RegulationPlace,
    RegulationSlot,
    RegulationSource,
)
from app.domain.tuning import MAX_PLAUSIBLE_GRADE_ID, TURN_BEARING_DISTANCE_ID, require_tuning
from app.infrastructure import derived_data_meta
from app.infrastructure.ground_m_srs import insert_ground_m_srs
from app.infrastructure.material_joins import material_from_clause
from app.infrastructure.orm_base import declared_metadata
from app.infrastructure.road_tile_sql import REGULATION_REFERENCE_HITS_SQL, ROAD_SURFACE_TILE_MVT_SQL, WAY_NAMES_SQL
from app.infrastructure.tuning_overrides import TuningOverrideStore
from app.infrastructure.source_models import (
    INGESTED_BBOX_SQL,
    Source,
    latest_succeeded_run_by_column_sql,
    ways_lookup_sql,
)
from app.infrastructure.vector_tile import TILE_EXTENT

logger = logging.getLogger("ridecompass.road_graph_repository")

#: 1文へ載せるidの数。1配列=1パラメータなので上限ではなく転送量の都合で切る。
ID_CHUNK_SIZE = 50_000


#: スキーマが依存する拡張。PostGIS の2つは**アプリの権限では入れられない**（スーパーユーザーを
#: 要求し、trustedでもない）ため、DBを作る人が先に入れる。`raster`は面のソースの列の型で、
#: 画素の数え上げをDB側で行うために要る。`pg_trgm`は地点の名前の部分一致の索引（`derived_models.py: PlaceRow`）の
#: 演算子の類、`btree_gist`は地点の群と位置を組にした索引（同じ）の群の列の演算子の類で、どちらも trusted なのでDBに
#: CREATE の権限があれば入れられる。
REQUIRED_EXTENSIONS = ("postgis", "postgis_raster", "pg_trgm", "btree_gist")


async def create_tables(engine: AsyncEngine) -> None:
    """ORMが宣言するスキーマと、地面の m の投影の行を作る（まっさらなDB向け）。

    実DBとの差は`backend/scripts/schema_gap.py`が測る。積み上げ式のmigrationは持たない
    ——正本は実DBで、ORMの宣言は「あるべき姿」である。

    拡張は**入れずに要求する**。入れるふりをすると、権限が無い環境で「機能拡張を作成する
    権限がありません」とだけ出て、何をすればよいかが伝わらない。
    """
    async with engine.begin() as conn:
        installed: set[str] = set(
            (await conn.execute(text("SELECT extname FROM pg_extension"))).scalars())
        missing = [name for name in REQUIRED_EXTENSIONS if name not in installed]
        if missing:
            commands = " ".join(f"CREATE EXTENSION {name};" for name in missing)
            raise RuntimeError(
                f"このDBに拡張 {', '.join(missing)} が入っていません。"
                f"スーパーユーザーで先に実行してください: {commands}")
        await conn.run_sync(declared_metadata().create_all)
        await derived_data_meta.insert_first_revision(conn)
        await insert_ground_m_srs(conn)


# --- 区間粒度の材料 -----------------------------------------------------------

#: 材料ではないが、材料と同じ1回のクエリで求まるため一緒に受け取る列。
_EXTRA_MATERIAL_ARRAY_COLUMNS: dict[str, str] = {
    "distance_m": "re.distance_m",
    # 逆向きの方位は、順方向の方位に180°を足したもの（`road_edges`は順方向だけを持つ）。
    "bearing_deg": "CASE WHEN ids.forward THEN re.bearing_deg"
                   " ELSE re.bearing_deg + CASE WHEN re.bearing_deg >= 180 THEN -180 ELSE 180 END END",
    **dict(zip(("mid_lat", "mid_lon"), midpoint_sql("nf.geom", "nt.geom"), strict=True)),
}

#: 列の並びは渡した3つ組の位置で固定する。**road_edgesへLEFT JOINする**——行が無い区間で
#: 配列が短くなると、以降の列と静かにずれる。
_EDGE_MATERIAL_ARRAYS_FROM = f"""
FROM unnest(CAST(:way_ids AS bigint[]), CAST(:segment_indexes AS int[]),
            CAST(:forwards AS boolean[]))
     WITH ORDINALITY AS ids(osm_way_id, segment_index, forward, ord)
LEFT JOIN road_edges re
       ON re.osm_way_id = ids.osm_way_id AND re.segment_index = ids.segment_index
LEFT JOIN LATERAL {ways_lookup_sql('ids.osm_way_id')} w ON true
{material_from_clause([*material_value_sql().values(), *_EXTRA_MATERIAL_ARRAY_COLUMNS.values()],
                      'ids.osm_way_id', 'ids.segment_index')}
LEFT JOIN road_nodes nf ON nf.osm_node_id = re.from_node_id
LEFT JOIN road_nodes nt ON nt.osm_node_id = re.to_node_id
"""

# 列の並びとSQLを1つの辞書から導く（別々に並べると、並びがずれても気付けない）。
_EDGE_MATERIAL_ARRAY_EXPRESSIONS = {**dict(sorted(material_value_sql().items())), **_EXTRA_MATERIAL_ARRAY_COLUMNS}
MATERIAL_ARRAY_COLUMN_ORDER: tuple[str, ...] = tuple(_EDGE_MATERIAL_ARRAY_EXPRESSIONS)

_EDGE_MATERIAL_ARRAYS_SQL = text(
    "SELECT "
    + ", ".join(
        f'array_agg(({expr}) ORDER BY ids.ord) AS "c_{name}"' for name, expr in _EDGE_MATERIAL_ARRAY_EXPRESSIONS.items()
    )
    + _EDGE_MATERIAL_ARRAYS_FROM
)


#: 区間ごとの断面の点の標高と道のりの位置を、渡した並びの順に1区間1行で読む。値の無い点はDBの側でNaNにする（受け取ってから
#: 1点ずつ置き換えると、全区間の点をPythonで回す）。
_EDGE_ELEVATION_PROFILES_SQL = text("""
SELECT array_replace(ee.elevation_profile_m, NULL, 'NaN'::real) AS elevation_profile_m, ee.elevation_profile_along_m
FROM unnest(CAST(:way_ids AS bigint[]), CAST(:segment_indexes AS int[]))
     WITH ORDINALITY AS ids(osm_way_id, segment_index, ord)
LEFT JOIN edge_elevation ee ON ee.osm_way_id = ids.osm_way_id AND ee.segment_index = ids.segment_index
ORDER BY ids.ord
""")


# --- グラフの読み出し ---------------------------------------------------------
#
# 区間は向きを持たない1行で、**有向の枝は道路網全体の配列を作るとき**
# （`infrastructure/road_network_assembly.py`）に作る。道の通行方向（`way_directions.direction`）が逆向きの枝を
# 作ってよいかを決める。

#: 取込範囲全体の区間（向きを持たない1行）と形。どの道も通行方向の行を持つ（作り直しが、向きの行の無い道があれば入れ替えずに
#: 止める。`batch/derive_cli.py: run`）ので、どの区間も通行方向を持つ。並びは`domain/road_network.py`の行順の前提。端のそばの向きは、
#: 折れ線の向き（始点→終点）に進むときと逆に進むときの両方を持ち、端から`:bearing_distance_m`の道のりの点までで測る
#: （区間がそれより短ければ端から端を見る）。
_NEAR_START = "ST_LineInterpolatePoint(re.geom, LEAST(1.0, :bearing_distance_m / re.distance_m))"
_NEAR_END = "ST_LineInterpolatePoint(re.geom, GREATEST(0.0, 1.0 - :bearing_distance_m / re.distance_m))"
_NETWORK_EDGES_SQL = text(f"""
SELECT re.osm_way_id, re.segment_index, re.from_node_id, re.to_node_id,
       w.highway, wm.direction, ST_AsBinary(re.geom) AS wkb,
       {bearing_sql("ST_StartPoint(re.geom)", _NEAR_START)} AS start_bearing_deg,
       {bearing_sql(_NEAR_END, "ST_EndPoint(re.geom)")} AS end_bearing_deg,
       {bearing_sql("ST_EndPoint(re.geom)", _NEAR_END)} AS reverse_start_bearing_deg,
       {bearing_sql(_NEAR_START, "ST_StartPoint(re.geom)")} AS reverse_end_bearing_deg
FROM road_edges re
JOIN LATERAL {ways_lookup_sql("re.osm_way_id")} w ON true
{material_from_clause(["wm.direction"], "re.osm_way_id")}
ORDER BY re.osm_way_id, re.segment_index
""")


#: 道路網全体の配列を作る読み出しが読む較正値。値は管理画面の今の値（`get_network_tuning`）で、文へ引数で渡る。
NETWORK_TUNING = (TURN_BEARING_DISTANCE_ID, MAX_PLAUSIBLE_GRADE_ID)

#: 区間の端点全件（`road_edges`の端点は外部キーで`road_nodes`に行を持つ）と、入る信号の交差点（入らなければ-1）と、集まる道の本数と、
#: 中にある停止要因の場所の種別の組（無ければ0）。
_NETWORK_NODES_SQL = text(f"""
SELECT rn.osm_node_id, ST_X(rn.geom) AS longitude, ST_Y(rn.geom) AS latitude,
       coalesce(sp.place_id, -1) AS signal_place, rn.branch_count,
       coalesce((SELECT bit_or({stop_kind_bit_sql("s.count_kind")}) FROM stop_place_nodes s
                 WHERE s.osm_node_id = rn.osm_node_id), 0) AS stop_kinds
FROM road_nodes rn
LEFT JOIN signal_place_nodes sp ON sp.osm_node_id = rn.osm_node_id
ORDER BY rn.osm_node_id
""")

#: 道路網の配列に置く、JARTIC の規制の当たり（`RoadGraphRepository.get_reference_regulations_of_network`）。条件の組を持たない規制の
#: 文は種類だけで決まるので、種類を一緒に読む。
_REFERENCE_NETWORK_HITS_SQL = text("""
SELECT h.regulation_id, h.kind, h.osm_way_id, h.segment_index, h.forward, h.exit_osm_way_id, h.exit_segment_index
FROM edge_traffic_regulations h
WHERE h.regulation_id IN (SELECT regulation_id FROM traffic_regulations WHERE source = :source)
""")
#: 自転車を降りるか通れない点（`RoadGraphRepository.get_dismount_points`）。
_DISMOUNT_POINTS_SQL = text("SELECT osm_way_id, segment_index, position, kind FROM edge_dismount_points"
                            " ORDER BY osm_way_id, segment_index, position, kind")
#: `_REFERENCE_NETWORK_HITS_SQL`を流す1束の行数。
_REFERENCE_HIT_CHUNK = 200_000

#: 取込範囲全体の道路網（`infrastructure/road_network_assembly.py`）を作る読み出し。置き場の
#: 形の署名はここから導く——材料の式を変えると、作り直すべき置き場が別名になる。較正値は文に値で入れず引数で渡す：
#: 較正値は派生の世代に結ばれ（作り直すと世代が進む）、署名に値を入れると、値を変えてから作り直すまで読み手の
#: 開ける置き場が無くなる。
NETWORK_SQL_SOURCES = (
    _NETWORK_EDGES_SQL,
    _NETWORK_NODES_SQL,
    _EDGE_MATERIAL_ARRAYS_SQL,
    _EDGE_ELEVATION_PROFILES_SQL,
    _REFERENCE_NETWORK_HITS_SQL,
    _DISMOUNT_POINTS_SQL,
)

def float_array(values: list) -> np.ndarray:
    """NoneはNaNになる。"""
    return np.array(values, dtype=np.float64)


def _bbox_params(bbox: BoundingBox) -> dict[str, float]:
    return {
        "xmin": bbox.min_longitude, "ymin": bbox.min_latitude,
        "xmax": bbox.max_longitude, "ymax": bbox.max_latitude,
    }


def _tile_params(z: int, x: int, y: int, bbox: BoundingBox) -> dict[str, object]:
    return {"z": z, "x": x, "y": y, **_bbox_params(bbox)}


class RoadGraphRepository:
    """道路網と材料の読み出し。1つのAsyncSessionを使う。"""

    def __init__(self, session: AsyncSession):
        self._session = session

    # --- 世代・カバレッジ ----------------------------------------------------

    async def get_data_revisions(self) -> derived_data_meta.DataRevisions:
        """派生データと生データの世代。派生の世代は道路網全体の配列の置き場の名前に、両方が派生データベースの書き出しの名前に入る。"""
        return await derived_data_meta.get_revisions(self._session)

    async def get_accident_years(self) -> list[int]:
        """事故データの収録年。

        事故の点の地図が読む取込（成功した最新の取込。点のタイルは生データを都度読む）が読んだ年（素性の`years`）を
        そのまま返す。実データの発生年を数えると、事故が1件も無かった年が落ちる。地図の説明文に使い、ここが
        正本で、**表示側は年を自分で持たない**。
        """
        row = await self._session.execute(text(
            f"SELECT r.origin->'years' AS years FROM {latest_succeeded_run_by_column_sql(':source')} r"),
            {"source": Source.ACCIDENT})
        value = row.scalar()
        if not isinstance(value, list):
            return []
        return sorted(int(year) for year in value)

    async def get_ingested_area(self) -> BoundingBox | None:
        """取り込んだ範囲（成功した最新の道路の取込が宣言した範囲）。道路をまだ取り込んでいなければNone。"""
        row = (await self._session.execute(text(INGESTED_BBOX_SQL))).mappings().one_or_none()
        if row is None:
            return None
        return BoundingBox(
            min_latitude=row["min_lat"], min_longitude=row["min_lon"],
            max_latitude=row["max_lat"], max_longitude=row["max_lon"],
        )

    # --- グラフ --------------------------------------------------------------

    async def get_network_tuning(self) -> dict[str, float]:
        """道路網全体の配列を作る読み出しが読む較正値（`NETWORK_TUNING`）の、管理画面の今の値。"""
        values = await TuningOverrideStore(self._session).read_values()
        return {param_id: values[param_id] for param_id in NETWORK_TUNING}

    def stream_network_edges(self, chunk_size: int, tuning: Mapping[str, float]) -> AsyncIterator[Sequence[Row]]:
        """取込範囲全体の区間を`chunk_size`行ずつ流す（`_NETWORK_EDGES_SQL`の並び）。`tuning`は`get_network_tuning`の値。"""
        bearing_distance_m = tuning[TURN_BEARING_DISTANCE_ID]
        require_tuning({TURN_BEARING_DISTANCE_ID: bearing_distance_m}, bearing_distance_m >= 0, "0以上")
        return self._stream(_NETWORK_EDGES_SQL.bindparams(bearing_distance_m=bearing_distance_m), chunk_size)

    async def get_network_regulations(self) -> NetworkRegulations:
        """区間と曲がる所に当たった交通規制と、規制ごとの条件の組（道路網の配列の規制の欄の元）。ルートと所要時間は、誤りを
        直す道がある OSM の規制だけで決めるので、出どころが OSM の規制だけを読む（`domain/traffic_regulation.py: RegulationSource`）。"""
        source = {"source": RegulationSource.OSM.value}
        regulations = (await self._session.execute(text(
            "SELECT regulation_id, kind FROM traffic_regulations WHERE source = :source ORDER BY regulation_id"), source)).all()
        index = {row.regulation_id: i for i, row in enumerate(regulations)}
        of_source = "regulation_id IN (SELECT regulation_id FROM traffic_regulations WHERE source = :source)"
        hits = (await self._session.execute(text(
            f"SELECT osm_way_id, segment_index, regulation_id, forward FROM edge_traffic_regulations WHERE {of_source}"
            " AND place = :place ORDER BY osm_way_id, segment_index, regulation_id"), {"place": RegulationPlace.EDGE.value, **source})).all()
        turns = (await self._session.execute(text(
            "SELECT osm_way_id, segment_index, forward, exit_osm_way_id, exit_segment_index, regulation_id"
            f" FROM edge_traffic_regulations WHERE {of_source} AND place = :place ORDER BY regulation_id, osm_way_id, segment_index,"
            " exit_osm_way_id, exit_segment_index"), {"place": RegulationPlace.TURN.value, **source})).all()
        slots = (await self._session.execute(text(
            f"SELECT regulation_id, {', '.join(SLOT_FIELDS)} FROM traffic_regulation_slots WHERE {of_source}"
            " ORDER BY regulation_id, slot"), source)).all()
        return NetworkRegulations(
            regulation_count=len(regulations),
            regulation_kind=np.array([REGULATION_KINDS.index(RegulationKind(row.kind)) for row in regulations], dtype=np.int8),
            hit_way=np.array([row.osm_way_id for row in hits], dtype=np.int64),
            hit_segment=np.array([row.segment_index for row in hits], dtype=np.int64),
            hit_regulation=np.array([index[row.regulation_id] for row in hits], dtype=np.int64),
            hit_forward=np.array([HIT_BOTH_WAYS if row.forward is None else int(row.forward) for row in hits], dtype=np.int8),
            slot_regulation=np.array([index[row.regulation_id] for row in slots], dtype=np.int64),
            slot_values=np.array([RegulationSlot(*row[1:]).as_values() for row in slots], dtype=np.int16).reshape(
                -1, len(SLOT_FIELDS)),
            turns=np.array([(*row[:5], index[row.regulation_id]) for row in turns], dtype=np.int64).reshape(-1, len(TURN_COLUMNS)),
        )

    async def get_reference_regulations_of_network(self) -> ReferenceRegulations:
        """道路網の配列に置く、区間と曲がる所に当たった JARTIC の規制のうち普通自転車も対象のもの。当たりは百万件を超えるので、
        条件の組を持つ規制の文だけを先に作り、当たりは束ごとに流して配列へ書く（組を持たない規制はいつも効く）。"""
        source: dict[str, object] = {"source": RegulationSource.JARTIC.value}
        slots: dict[str, list[RegulationSlot]] = {}
        for row in await self._session.execute(text(
                f"SELECT regulation_id, {', '.join(SLOT_FIELDS)} FROM traffic_regulation_slots WHERE regulation_id IN"
                " (SELECT regulation_id FROM traffic_regulations WHERE source = :source) ORDER BY regulation_id, slot"), source):
            slots.setdefault(row.regulation_id, []).append(RegulationSlot(*row[1:]))
        notes: dict[tuple[str, str, str], int] = {}

        def note_index(kind: str, regulation_slots: Sequence[RegulationSlot]) -> int:
            note = regulation_note(RegulationKind(kind), regulation_slots)
            return -1 if note is None else notes.setdefault(note, len(notes))

        note_of_slotted = {regulation_id: note_index(kind, slots[regulation_id]) for regulation_id, kind in (await self._session.execute(text(
                               "SELECT regulation_id, kind FROM traffic_regulations WHERE regulation_id = ANY(:ids)"),
                               {"ids": list(slots)})).all()}
        del slots
        columns: list[list[np.ndarray]] = [[] for _ in range(6)]
        async for chunk in self._stream(_REFERENCE_NETWORK_HITS_SQL, _REFERENCE_HIT_CHUNK, source):
            note = np.array([note_of_slotted[row.regulation_id] if row.regulation_id in note_of_slotted
                             else note_index(row.kind, ()) for row in chunk], dtype=np.int32)
            keep = note >= 0
            for column, values in zip(columns, (
                    [row.osm_way_id for row in chunk], [row.segment_index for row in chunk],
                    [HIT_BOTH_WAYS if row.forward is None else int(row.forward) for row in chunk],
                    [-1 if row.exit_osm_way_id is None else row.exit_osm_way_id for row in chunk],
                    [-1 if row.exit_segment_index is None else row.exit_segment_index for row in chunk], note), strict=True):
                column.append(np.asarray(values, dtype=np.int64)[keep])
        way, segment, forward, exit_way, exit_segment, hit_note = (
            np.concatenate(column) if column else np.zeros(0, dtype=np.int64) for column in columns)
        return ReferenceRegulations(way, segment, forward, exit_way, exit_segment, hit_note, tuple(notes))

    async def get_dismount_points(self) -> dict[str, np.ndarray]:
        """`RoadNetwork`の`dismount_*`の欄（当たった区間の鍵の昇順）。"""
        rows = (await self._session.execute(_DISMOUNT_POINTS_SQL)).all()
        kinds = list(DISMOUNT_POINTS)
        return {"dismount_key": edge_key(np.array([row.osm_way_id for row in rows], dtype=np.int64),
                                         np.array([row.segment_index for row in rows], dtype=np.int64)),
                "dismount_position": np.array([row.position for row in rows], dtype=np.float32),
                "dismount_kind": np.array([kinds.index(row.kind) for row in rows], dtype=np.int8)}

    async def get_reference_regulations(self, bbox: BoundingBox, *, points: bool
                                        ) -> tuple[list[ReferenceHit], dict[str, list[RegulationSlot]]]:
        """地図の参考の層が描く、枠`bbox`に掛かる区間に当たった JARTIC の規制の当たりと、規制ごとの条件の組。`points`でなければ、区間の
        終わり・曲がる所の当たり（点で描くもの）は読まない。"""
        hits = [ReferenceHit(row.regulation_id, RegulationKind(row.kind), RegulationPlace(row.place), row.osm_way_id,
                             row.segment_index, row.forward, row.highway, bytes(row.shape))
                for row in await self._session.execute(
                    REGULATION_REFERENCE_HITS_SQL, {**_bbox_params(bbox), "source": RegulationSource.JARTIC.value,
                                                    "points": points})]
        slots: dict[str, list[RegulationSlot]] = {}
        if hits:
            for row in await self._session.execute(text(
                    f"SELECT regulation_id, {', '.join(SLOT_FIELDS)} FROM traffic_regulation_slots"
                    " WHERE regulation_id = ANY(:ids) ORDER BY regulation_id, slot"),
                    {"ids": sorted({hit.regulation_id for hit in hits})}):
                slots.setdefault(row.regulation_id, []).append(RegulationSlot(*row[1:]))
        return hits, slots

    def stream_network_nodes(self, chunk_size: int) -> AsyncIterator[Sequence[Row]]:
        """区間の端点になりうるノード全件を`chunk_size`行ずつ流す（`osm_node_id`の昇順）。"""
        return self._stream(_NETWORK_NODES_SQL, chunk_size)

    async def _stream(self, statement: TextClause, chunk_size: int,
                      params: dict[str, object] | None = None) -> AsyncIterator[Sequence[Row]]:
        result = await self._session.stream(statement, params)
        async for chunk in result.partitions(chunk_size):
            yield chunk

    # --- 材料 ----------------------------------------------------------------

    async def get_edge_material_arrays(
        self, way_ids: list[int], segment_indexes: list[int], forwards: list[bool]
    ) -> EdgeMaterialArrays:
        """有向の区間（`(osm_way_id, segment_index, forward)`を位置で揃えた3本の列）の材料を、
        **DB側で導出し、数値の行列と分類の列として**受け取る。

        区間数に比例するPythonの仕事を持たない。**すべての列が同じ並びを持つ**必要がある
        （1つでも違うと値が列の間で静かにずれ、エラーは出ない）。並びは渡した区間の位置
        （`WITH ORDINALITY`）で固定する。
        """
        numeric_ids, categorical_ids = material_array_columns()
        raw: dict[str, list] = {name: [] for name in MATERIAL_ARRAY_COLUMN_ORDER}
        n = len(way_ids)
        for start in range(0, n, ID_CHUNK_SIZE):
            stop = start + ID_CHUNK_SIZE
            row = (await self._session.execute(_EDGE_MATERIAL_ARRAYS_SQL, {
                "way_ids": way_ids[start:stop], "segment_indexes": segment_indexes[start:stop],
                "forwards": forwards[start:stop],
            })).one()
            for name in raw:
                raw[name].extend(getattr(row, f"c_{name}") or [])

        # 断面から求める材料（`domain/material_catalog.py: ProfileMaterial`）は値式を持たず、列は値を持たない（NaN）。
        numeric_values = np.full((n, len(numeric_ids)), np.nan, dtype=EDGE_VALUE_DTYPE)
        for i, material_id in enumerate(numeric_ids):
            if material_id in raw:
                numeric_values[:, i] = float_array(raw[material_id])

        return EdgeMaterialArrays(
            numeric_ids=numeric_ids, numeric_values=numeric_values,
            categorical_ids=categorical_ids,
            # 値式を持たない分類の材料（`domain/material_catalog.py: RegulationMaterial`）は、宣言の語彙の値なしの列で返す（配列を作るときに埋める）。
            categorical_columns=tuple(
                CategoricalColumn.encode(raw[material_id]) if material_id in raw
                else CategoricalColumn(np.zeros(n, dtype=np.int16), (None, *MATERIAL_CATALOG[material_id].value_labels))
                for material_id in categorical_ids),
            **{name: float_array(raw[name]) for name in _EXTRA_MATERIAL_ARRAY_COLUMNS},
        )

    async def get_edge_elevation_profiles(
        self, way_ids: list[int], segment_indexes: list[int]
    ) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """区間（位置で揃えた2本の列）ごとの断面の点の数（int32）と、点を区間の順に隙間なく並べた標高（m、float32、値の無い点は
        NaN）と位置（区間の長さに対する割合、float32）。点は区間ごとに順方向に並ぶ。標高の行が無い区間は点を持たない。
        区間ごとの小さな配列は作らない（区間が多いと、その入れ物だけで点の配列の何倍ものメモリになる）。"""
        counts: list[np.ndarray] = []
        elevations: list[np.ndarray] = []
        positions: list[np.ndarray] = []
        for start in range(0, len(way_ids), ID_CHUNK_SIZE):
            stop = start + ID_CHUNK_SIZE
            rows = (await self._session.execute(_EDGE_ELEVATION_PROFILES_SQL, {
                "way_ids": way_ids[start:stop], "segment_indexes": segment_indexes[start:stop],
            })).all()
            points = np.fromiter((len(row.elevation_profile_m or ()) for row in rows), dtype=np.int32, count=len(rows))
            ends = np.cumsum(points, dtype=np.int64)
            total = int(ends[-1]) if len(ends) else 0
            position = np.empty(total, dtype=np.float32)
            for row, end, n in zip(rows, ends, points, strict=True):
                position[end - n:end] = along_fractions(row.elevation_profile_along_m or (), int(n))
            counts.append(points)
            elevations.append(np.fromiter(chain.from_iterable(row.elevation_profile_m or () for row in rows),
                                          dtype=np.float32, count=total))
            positions.append(position)
        return (np.concatenate([np.zeros(0, dtype=np.int32), *counts]),
                np.concatenate([np.zeros(0, dtype=np.float32), *elevations]),
                np.concatenate([np.zeros(0, dtype=np.float32), *positions]))

    async def get_way_tags_by_osm_way_id(
        self, osm_way_id: int
    ) -> tuple[str, dict[str, str]] | None:
        """osm_way_id完全一致で(highway, tags)を返す。道は種別を必ず持つ（`source_features_way_has_kind`）。

        空間マッチ（半径内最近傍）は、交差点付近など複数の道路が近接する場所で、実際に
        クリックされたフィーチャーとは別の道路を拾いうる。フィーチャーが指す行そのものを
        引き直すことで、この不整合を構造的に防ぐ。
        """
        row = (await self._session.execute(text(f"""
            SELECT w.highway, w.tags
            FROM {ways_lookup_sql(":osm_way_id")} w
        """), {"osm_way_id": str(osm_way_id)})).first()
        if row is None:
            return None
        return (row.highway, row.tags)

    async def get_way_names(self, osm_way_ids: Sequence[int]) -> dict[int, tuple[str | None, str | None]]:
        """道の番号→道路名・路線番号（`road_tile_sql.py: WAY_NAMES_SQL`。値の無いものはNone）。道の生データに無い道は載らない。"""
        rows = await self._session.execute(WAY_NAMES_SQL, {"ids": list(osm_way_ids)})
        return {row.osm_way_id: (row.name, row.ref) for row in rows}

    async def get_road_feature_tile_mvt(
        self, layer_name: str, z: int, x: int, y: int, bbox: BoundingBox, feature_keys: Sequence[str], shapes: Sequence[bytes],
        layer_values: Mapping[str, Mapping[str, str | float]],
    ) -> bytes | None:
        """道のフィーチャーのMVTタイル1枚（レイヤー名`layer_name`。路面タイルとレンズのタイル）。フィーチャーは鍵`feature_keys`と、
        同じ並びの形`shapes`（道の線か曲がる所の標識の点。経度・緯度の WKB）。`layer_values`はフィーチャーの鍵→プロパティの名前→値（値の無い道は載せない）。
        契約は`get_tile_mvt`と同じ。"""
        return await self._tile_mvt(ROAD_SURFACE_TILE_MVT_SQL, layer_name, z, x, y, bbox, {
            "keys": list(feature_keys), "shapes": list(shapes),
            "layer_values": json.dumps(layer_values, ensure_ascii=False)})

    async def get_tile_mvt(
        self, sql: TextClause, layer_name: str, z: int, x: int, y: int, bbox: BoundingBox
    ) -> bytes | None:
        """`(covered, tile)`の1行を返すMVT生成SQLを流し、タイル1枚をPostGIS側（ST_AsMVT）で丸ごと生成して返す。

        取込範囲外はNone（呼び出し側が空タイルへのフォールバックを判断する）。範囲内で
        対象が1つも無い場合は空バイト列（有効な空MVT、「無いことを確認済み」の
        正常応答でNoneとは区別される）。
        """
        return await self._tile_mvt(sql, layer_name, z, x, y, bbox, {})

    async def _tile_mvt(
        self, sql: TextClause, layer_name: str, z: int, x: int, y: int, bbox: BoundingBox, params: Mapping[str, object]
    ) -> bytes | None:
        result = await self._session.execute(sql, {
            **_tile_params(z, x, y, bbox),
            "layer_name": layer_name, "extent": TILE_EXTENT, **params,
        })
        covered, tile = result.one()
        if not covered:
            return None
        # 範囲内で対象0行のときST_AsMVT（集約関数）はNULLを返す。長さ0のバイト列は
        # 「featureが1つも無い有効なMVT」としてMapLibreがそのまま受理する。
        return bytes(tile) if tile is not None else b""


