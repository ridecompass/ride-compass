"""地図の歩行者用の道の層（`domain/footpaths.py`）のタイル（MVT）を焼く SQL。`(covered, tile)`の1行を返す。"""

from sqlalchemy import text

from app.domain.footpaths import FOOTPATH_KIND_PROPERTY, FOOTPATH_KIND_SQL, FOOTPATH_WAY_SQL
from app.infrastructure.derived_models import RoadWayRow
from app.infrastructure.source_models import COVERAGE_SQL, WAYS_SOURCE_SQL
from app.infrastructure.vector_tile import TILE_BUFFER, TILE_EXTENT

# 道の生データから層に載せる道を、タイルの境の外の幅（`TILE_BUFFER`）まで読み、道の種類が同じでつながる線を1つの地物につなぐ
# （つないだ形はつながりごとの地物に分ける）。道路網の道は地図の道の線が描くので載せない。カバレッジ外では CASE 式が MVT を作る
# 副問い合わせを評価しない。
FOOTPATH_TILE_MVT_SQL = text(
    f"""
    WITH coverage AS ({COVERAGE_SQL}),
    ways AS NOT MATERIALIZED (
        SELECT
            {FOOTPATH_KIND_SQL} AS kind,
            ST_AsMVTGeom(ST_Transform(w.geom, 3857), ST_TileEnvelope(:z, :x, :y), :extent, {TILE_BUFFER}, true) AS geom
        FROM {WAYS_SOURCE_SQL} w
        WHERE w.geom && ST_Transform(ST_TileEnvelope(:z, :x, :y, margin => {TILE_BUFFER / TILE_EXTENT}), 4326)
          AND {FOOTPATH_WAY_SQL}
          AND NOT EXISTS (SELECT 1 FROM {RoadWayRow.__tablename__} r WHERE r.osm_way_id = w.osm_way_id)
    )
    SELECT
        coverage.covered,
        CASE WHEN coverage.covered THEN (
            SELECT ST_AsMVT(mvt.*, :layer_name, :extent, 'geom') FROM (
                SELECT part.geom, merged.kind AS {FOOTPATH_KIND_PROPERTY}
                FROM (
                    SELECT ST_LineMerge(ST_Collect(geom)) AS geom, kind
                    FROM ways
                    WHERE geom IS NOT NULL
                    GROUP BY kind
                ) merged
                CROSS JOIN LATERAL ST_Dump(merged.geom) part
            ) mvt
        ) END AS tile
    FROM coverage
    """
)
