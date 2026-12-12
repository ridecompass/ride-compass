"""地図の路面タイル（MVT）を焼くSQLと、道の名前を引くSQL。焼くフィーチャーとその形は引数で受け、ここではフィーチャーを選ばない。"""

from sqlalchemy import text

from app.domain.road_features import ONE_WAY_PROPERTY
from app.domain.traffic_regulation import RegulationPlace
from app.infrastructure.cache_identity import shape_digest
from app.infrastructure.source_models import COVERAGE_SQL, ways_lookup_sql
from app.infrastructure.vector_tile import TILE_BUFFER

#: 道路名・路線番号の生値（OSM の`name`・`ref`）。空は値が無いものとして出す。
_NAME_SQL = "NULLIF(btrim(w.tags->>'name'), '')"
_REF_SQL = "NULLIF(btrim(w.tags->>'ref'), '')"

# 路面タイル（MVT）をPostGIS側で丸ごと生成する。転送は完成済みタイル1個で済み、枠で切るのとエンコードはPostGISのC実装が担う
# （Pythonで地物を1つずつ切って焼くと、引いたズームで数倍遅い）。
#
# フィーチャーは鍵（`:keys`）と形（`:shapes`。道の線か、曲がる所の標識の点。経度・緯度の WKB）を同じ並びの配列で受ける。焼くのは地図が塗るものだけ: 形と、
# 地図の線の層の値と当たる0次ハードフィルタ（`:layer_values`。`feature_key`→層のid→値のJSON。値の無い道は形だけで載る）。層の値は
# jsonbの列のまま渡し、ST_AsMVTが層のidごとのプロパティに広げる。鍵は層の値を結ぶためだけに使い、タイルへは焼かない。
# どのズームも、層の値が同じでつながる線を1つの地物につなぐ（線の本数と点が減る）。つないだ形はつながりごとの地物に分け、
# 離れた線を1つの地物にしない（押した線を強調する層で、押した線とつながっていない同じ値の線まで光らせない）。つなぐのはタイルの
# 座標へ写した後の形で、タイルの外へ出た所は切れたまま。生成が辿れる向き（`ONE_WAY_PROPERTY`。線の向きに対する向き）を持つ道は、
# 線の向きを保ってつなぐ（保たないと、逆に描いた線を裏返してつなぎ、載せた向きと線の向きが食い違う）。曲がる所の標識等の点は
# つながずにそのまま載せる（線をつなぐ関数は点を落とす）。
#
# カバレッジ判定も同じクエリへ畳み込み、1タイルあたりのDB往復を1回にする。CASE式は条件が
# falseの分岐を評価しないため、カバレッジ外ではMVT生成のサブクエリ自体が実行されない。
#
# `features`は1回だけ求めて点と線の枝で読む。枝の形の絞り込みを`features`へ押し込ませると、配列を広げた行数の見積もりが
# 桁で下がり、層の値との結合に入れ子のループが選ばれて、比べる回数がフィーチャーの数と層の値の数の積になる。
ROAD_SURFACE_TILE_MVT_SQL = text(
    f"""
    WITH coverage AS ({COVERAGE_SQL}),
    layer_values AS (SELECT key AS feature_key, value AS layers FROM jsonb_each(CAST(:layer_values AS jsonb))),
    features AS MATERIALIZED (
        SELECT
            ST_AsMVTGeom(
                ST_Transform(ST_GeomFromWKB(src.shape, 4326), 3857), ST_TileEnvelope(:z, :x, :y), :extent, {TILE_BUFFER}, true
            ) AS geom,
            src.feature_key,
            layer_values.layers
        FROM unnest(CAST(:keys AS text[]), CAST(:shapes AS bytea[])) AS src(feature_key, shape)
        LEFT JOIN layer_values ON layer_values.feature_key = src.feature_key
    )
    SELECT
        coverage.covered,
        CASE WHEN coverage.covered THEN (
            SELECT ST_AsMVT(mvt.*, :layer_name, :extent, 'geom') FROM (
                SELECT geom, layers
                FROM features
                WHERE ST_Dimension(geom) = 0
                UNION ALL
                SELECT part.geom, merged.layers
                FROM (
                    SELECT ST_LineMerge(ST_Collect(geom), COALESCE(layers ? '{ONE_WAY_PROPERTY}', false)) AS geom, layers
                    FROM features
                    WHERE ST_Dimension(geom) = 1
                    GROUP BY layers
                ) merged
                CROSS JOIN LATERAL ST_Dump(merged.geom) part
            ) mvt
        ) END AS tile
    FROM coverage
    """
)


#: 道の番号（`:ids`）ごとの道路名・路線番号。**第三者が編集できる生値で対訳表を持たない**ため、表示に埋め込む側は必ずエスケープする。
#: 道の生データに無い道は行を返さない。
WAY_NAMES_SQL = text(
    f"""
    SELECT ids.osm_way_id, {_NAME_SQL} AS name, {_REF_SQL} AS ref
    FROM unnest(CAST(:ids AS bigint[])) AS ids(osm_way_id)
    JOIN LATERAL {ways_lookup_sql('ids.osm_way_id')} w ON true
    """
)


#: タイルのディスク／Redisキャッシュの鍵に入る**形の署名**。焼き込むSQLから導出するため、
#: 列や分類タグを変えれば自動的に別の鍵になる。DBの中身が作り直されたことは署名では表せない。
ROAD_SURFACE_TILE_SHAPE = shape_digest(ROAD_SURFACE_TILE_MVT_SQL)


#: 枠（`:xmin`〜`:ymax`）に掛かる区間に当たった、出どころ`:source`の規制の当たりと描く形（区間の当たりは区間の線、区間の終わり・曲がる所の
#: 当たりは、効く向きに通って着く端の点。点は`:points`のときだけ読む）と、区間の道の種別。
#: 出どころは当たりごとに規制の番号で引く（スカラーの副問い合わせは結合へ畳まれず、番号の索引で当たった規制だけを読む）。規制の表と
#: 結合すると、道の副問い合わせで行数の見積もりが膨らみ、終わりの並べ替えを避けて規制の表の全件を番号順に並べるマージ結合が選ばれる。
REGULATION_REFERENCE_HITS_SQL = text(f"""
SELECT h.regulation_id, h.kind, h.place, h.osm_way_id, h.segment_index, h.forward, w.highway,
       ST_AsBinary(CASE WHEN h.place = '{RegulationPlace.EDGE.value}' THEN e.geom
                        WHEN h.forward THEN ST_EndPoint(e.geom) ELSE ST_StartPoint(e.geom) END) AS shape
FROM road_edges e
JOIN edge_traffic_regulations h USING (osm_way_id, segment_index)
LEFT JOIN LATERAL {ways_lookup_sql("h.osm_way_id")} w ON true
WHERE e.geom && ST_MakeEnvelope(:xmin, :ymin, :xmax, :ymax, 4326)
  AND (SELECT r.source FROM traffic_regulations r WHERE r.regulation_id = h.regulation_id) = :source
  AND (:points OR h.place = '{RegulationPlace.EDGE.value}')
ORDER BY h.regulation_id, h.osm_way_id, h.segment_index
""")
