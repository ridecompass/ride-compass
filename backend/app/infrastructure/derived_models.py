"""生データから導いたもののPostGISスキーマ（SQLAlchemy ORM）。

**表は「書く段 × 行の母集団」ごとに分ける**。どの表も書く段（`batch/derive_cli.py: STAGES`）は1つで、段は自分の表を
空にしてから埋める。表に列を1つ足したら、作り直すのはその表を書く段（と、入口が足す後ろの段）だけでよい。
読む側は、材料の式が読む列を持つ表だけを主キーで結ぶ（`material_joins.py: material_from_clause`）。

| 粒度 | 形・鍵の表（区間を切る段が書く） | 値の表 |
|---|---|---|
| 線（細） | `road_edges`（交差点で切った区間の形） | 値を出す段ごとに1表。区間の鍵が主キーで、`road_edges`を指す |
| 線（粗） | `road_ways`（区間を持つ道の鍵） | 値を出す段ごとに1表。道の鍵が主キーで、`road_ways`を指す |
| 点 | `road_nodes`（区間の端点） | 頂点の値は`road_nodes`を指す。種別は頂点でない点にも付くので指さない |
| 地点 | `places` | 名前のある地点の全部（立ち寄り先は群を持つ行）。道の網とは別の点で、OpenStreetMap由来の値を持たない |
| 住所の区画 | `address_areas` / `address_search_keys` / `address_blocks` | 区画と、区画を引く鍵と、区画の中の街区・地番 |

値の表は、段が値を出せた行だけを持つ表と、母集団の全行を持つ表がある（どちらかは表ごとのdocstringが書く）。値を出せた行だけの
表は、値の列が空を許さない——行が無いことが値が無いことを表す。

面（ラスタ）の派生は持たない——面の生データを読む出口は「そのまま見せる」か「線へ
落とす」のどちらかで、面のままの中間結果を要る相手がいない。

どの取込から作ったかは行ごとに持たず、作り直しごとに全ソースぶんを記録する
（`derived_data_meta.py: DerivedSourceRunRow`）。派生の表であることは表の印（`orm_base.py: DERIVED`）で宣言する。
"""

from geoalchemy2 import Geometry
from sqlalchemy import (
    REAL,
    BigInteger,
    Boolean,
    CheckConstraint,
    Computed,
    ForeignKey,
    ForeignKeyConstraint,
    Identity,
    Index,
    Integer,
    SmallInteger,
    String,
    UniqueConstraint,
    column,
    text,
    func,
)
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Mapped, mapped_column

from app.infrastructure.orm_base import DERIVED, Base
from app.infrastructure.source_models import LULC_CLASS_PIXELS, Source
from app.domain.address_area import ADDRESS_AREA_LEVELS, BLOCK_KINDS
from app.domain.hard_spots import DISMOUNT_POINTS
from app.domain.landcover import landcover_key
from app.domain.material_sql import sql_literals
from app.domain.stop_place import BRAND_CHAIN_PREFIX, StopPlaceGroup
from app.domain.traffic import DIRECTIONS, NODE_KINDS, POI_COUNT_KINDS, STOP_DIRECTION_COLUMNS, poi_count_column
from app.domain.traffic_regulation import (
    DAYS_MAX,
    MINUTES_PER_DAY,
    RegulationPlace,
    RegulationShape,
    RegulationSource,
)

#: 数えた値は負にならない。0は数えた結果の「1つも無い」。
#: 件数は小数を持つ——区間の端に乗るものは前後の区間が0.5ずつ持つ（`batch/derive_counts.py`）。
_COUNT_COLUMNS = ("intersection_count", *(poi_count_column(kind) for kind in sorted(POI_COUNT_KINDS)),
                  *STOP_DIRECTION_COLUMNS.values())

#: 土地被覆の割合の列。クラスが1つ増えてもここは変わらない。
_LANDCOVER_COLUMNS = tuple(
    "lc_" + landcover_key(name) for name in LULC_CLASS_PIXELS)

#: 割合の合計が100からずれてよい幅。REALの丸めだけを吸収する幅で、実際の値はちょうど
#: 100になる。
_PERCENT_SUM_TOLERANCE = 0.1


def _count_checks(table: str) -> tuple[CheckConstraint, ...]:
    """数の表の「値が不整合になりえない」制約。読み出し側が毎回この条件を書かずに済むように、入れられない側で止める。"""
    return tuple(CheckConstraint(f"{column} >= 0", name=f"{table}_{column}_not_negative")
                 for column in _COUNT_COLUMNS)


def _landcover_checks(table: str) -> tuple[CheckConstraint, ...]:
    """土地被覆の表の制約。割合は全部あって合計が100。"""
    total = " + ".join(_LANDCOVER_COLUMNS)
    return (
        *(CheckConstraint(f"{column} BETWEEN 0 AND 100", name=f"{table}_{column}_is_percent")
          for column in _LANDCOVER_COLUMNS),
        CheckConstraint(f"abs(({total}) - 100) <= {_PERCENT_SUM_TOLERANCE}", name=f"{table}_landcover_shares_sum_to_100"),
    )


def _vocabulary_check(table: str, column: str, values: frozenset[str]) -> CheckConstraint:
    """派生の段がSQLで直接書く語彙の列に、domainの宣言の外の値を入れさせない制約。NULLは通す。"""
    return CheckConstraint(f"{column} IN ({sql_literals(sorted(values))})", name=f"{table}_{column}_known")


def grouped_place_sql(alias: str | None = None) -> str:
    """群を持つ地点（立ち寄り先）の条件。地点の位置の部分索引の条件で、範囲で引く読み手もこの式で絞ると索引が使われる。"""
    return f"{alias + '.' if alias else ''}place_group IS NOT NULL"


# 続きに使う住所の鍵の条件。鍵の長さの部分索引の条件で、続きを引く読み手もこの式で絞ると索引が使われる。
CONTINUABLE_KEY_SQL = "continuable"


def _edge_key(table: str) -> ForeignKeyConstraint:
    """区間の値の表が区間を指す外部キー。区間の行を作り直すと、値の行も一緒に消える。"""
    return ForeignKeyConstraint(["osm_way_id", "segment_index"],
                                ["road_edges.osm_way_id", "road_edges.segment_index"],
                                ondelete="CASCADE", name=f"{table}_edge_fkey")


class _EdgeKey:
    osm_way_id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    segment_index: Mapped[int] = mapped_column(SmallInteger, primary_key=True)


class _WayKey:
    osm_way_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("road_ways.osm_way_id", ondelete="CASCADE"), primary_key=True, autoincrement=False)


class _Counts:
    intersection_count: Mapped[float] = mapped_column(REAL, nullable=False)
    poi_signal: Mapped[float] = mapped_column(REAL, nullable=False)
    poi_crossing: Mapped[float] = mapped_column(REAL, nullable=False)
    poi_stop: Mapped[float] = mapped_column(REAL, nullable=False)
    # 道の形の向き・その逆に走るときだけの一時停止（`domain/traffic.py: STOP_DIRECTION_COLUMNS`）。
    poi_stop_forward: Mapped[float] = mapped_column(REAL, nullable=False)
    poi_stop_backward: Mapped[float] = mapped_column(REAL, nullable=False)
    poi_level_crossing: Mapped[float] = mapped_column(REAL, nullable=False)
    poi_barrier: Mapped[float] = mapped_column(REAL, nullable=False)


class _Landcover:
    lc_water: Mapped[float] = mapped_column(REAL, nullable=False)
    lc_trees: Mapped[float] = mapped_column(REAL, nullable=False)
    lc_flooded_veg: Mapped[float] = mapped_column(REAL, nullable=False)
    lc_crops: Mapped[float] = mapped_column(REAL, nullable=False)
    lc_built: Mapped[float] = mapped_column(REAL, nullable=False)
    lc_bare: Mapped[float] = mapped_column(REAL, nullable=False)
    lc_snow_ice: Mapped[float] = mapped_column(REAL, nullable=False)
    lc_rangeland: Mapped[float] = mapped_column(REAL, nullable=False)


class RoadEdgeRow(Base):
    """道を交差点で切った区間1本。**向きでは分けない**。

    向きが持つ情報はいずれも導ける——逆向きの方位は順方向の方位に180°を足し、勾配は符号を反転し、通行の可否は道の属性
    （一方通行）から決まる。有向グラフは探索がメモリ上で組む実行時の構成物で、表が両向きの行を持つ必要はない。
    """

    __tablename__ = "road_edges"
    __table_args__ = (
        # 長さ0・頂点1点の区間は作らない。読み出し側が毎回0除算を避ける条件を書かずに済む。
        CheckConstraint("distance_m > 0", name="road_edges_distance_m_positive"),
        CheckConstraint("NOT ST_IsEmpty(geom) AND ST_NumPoints(geom) >= 2",
                        name="road_edges_geom_has_two_points"),
        # 区間単位のズームの路面タイル・道路網の切り出しは、区間を形の範囲で
        # 直接絞る。無いと区間の全件を総なめにする。
        Index("idx_road_edges_geom", "geom", postgresql_using="gist"),
        {"info": DERIVED},
    )

    #: 親の道。区間は道を切って作る派生なので、対応する道が必ず`road_ways`にある（`derive_topology`が道の行を先に入れる）。
    osm_way_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("road_ways.osm_way_id"), primary_key=True, autoincrement=False)
    #: 道の何番目の区間か。
    segment_index: Mapped[int] = mapped_column(SmallInteger, primary_key=True)

    #: 区間の端点。**必ず`road_nodes`に行がある**——道路網の配列の頂点は`road_nodes`から読むので、探索が端点を欠かさずに読める。
    #: 親子の向きがそのままなので外部キーで縛れる（`derive_topology`がノードを先に入れる）。
    from_node_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("road_nodes.osm_node_id"), nullable=False)
    to_node_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("road_nodes.osm_node_id"), nullable=False)

    geom: Mapped[object] = mapped_column(
        Geometry("LINESTRING", srid=4326, spatial_index=False), nullable=False)
    #: 長さは丸めない。4.8 cmの区間が実在し、0へ落とすと読み出し側が除算を守る羽目になる。
    distance_m: Mapped[float] = mapped_column(REAL, nullable=False)
    #: 順方向の方位（始点から終点を見た向き）。
    bearing_deg: Mapped[float] = mapped_column(REAL, nullable=False)


class RoadWayRow(Base):
    """区間を持つ道1本の鍵。道の値の表と区間が指す親で、値を持たない。"""

    __tablename__ = "road_ways"
    __table_args__ = ({"info": DERIVED},)

    osm_way_id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)


class RoadNodeRow(Base):
    """区間の端点（グラフの頂点）1つ。ただの形状頂点は持たない。**生データのノードを覆わない**。"""

    __tablename__ = "road_nodes"
    __table_args__ = ({"info": DERIVED},)

    osm_node_id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    #: 位置。区間の形の端の点から取る——生データのノードは取込範囲の外の点を持たないが、範囲の縁をまたぐ道の区間は
    #: 範囲の外にも端点を持つ。
    geom: Mapped[object] = mapped_column(Geometry("POINT", srid=4326, spatial_index=False), nullable=False)
    #: 頂点に集まる道の本数。頂点を端に持つ区間の端の数で、グラフの位相としての次数（隣接する頂点の数）とは別物——2本の枝が
    #: 同じ次の交差点へ向かうと次数は1つに潰れる。交差点の密度と、曲がりの待ち・案内を足す分かれ道の判定に要るのは枝の本数のほう。
    branch_count: Mapped[int] = mapped_column(SmallInteger, nullable=False)


class EdgeElevationRow(_EdgeKey, Base):
    """区間の標高の断面（揺れを間引いた点の標高と位置）。値のある点が2つ以上の区間だけが行を持つ。

    点は順方向の並びだけ持ち、逆向きは読む側が点を逆に辿る。両端の標高・獲得/喪失・勾配の要約は、道路網の配列を作るときに
    この点から出す（`domain/elevation_profile.py: profile_summaries`）。
    """

    __tablename__ = "edge_elevation"
    __table_args__ = (
        _edge_key("edge_elevation"),
        CheckConstraint("cardinality(elevation_profile_m) = cardinality(elevation_profile_along_m)",
                        name="edge_elevation_profile_lengths_match"),
        CheckConstraint("cardinality(array_remove(elevation_profile_m, NULL)) >= 2",
                        name="edge_elevation_profile_has_two_values"),
        CheckConstraint("array_position(elevation_profile_along_m, NULL) IS NULL",
                        name="edge_elevation_profile_along_has_no_null"),
        {"info": DERIVED},
    )

    #: 順方向に並べた断面の点の標高（m）。点の位置は`elevation_profile_along_m`が持つ。値の無い点はNULL。
    elevation_profile_m: Mapped[list[float | None]] = mapped_column(ARRAY(REAL), nullable=False)
    #: 断面の点ごとの、区間の始まりから道に沿って測った位置（m）。`elevation_profile_m`と同じ並び。点は揺れを間引いた
    #: あとの点なので間隔はそろわない。
    elevation_profile_along_m: Mapped[list[float]] = mapped_column(ARRAY(REAL), nullable=False)


class EdgeLandcoverRow(_EdgeKey, _Landcover, Base):
    """区間の周りの帯の土地被覆の割合。有効画素の足りた区間だけが行を持つ。"""

    __tablename__ = "edge_landcover"
    __table_args__ = (_edge_key("edge_landcover"), *_landcover_checks("edge_landcover"), {"info": DERIVED})


class EdgeCountsRow(_EdgeKey, _Counts, Base):
    """区間に付く数（交差点・停止要因）と、区間の上の柵・車止め等の点の種類。全区間が行を持つ。"""

    __tablename__ = "edge_counts"
    __table_args__ = (_edge_key("edge_counts"), *_count_checks("edge_counts"), {"info": DERIVED})

    #: 区間の上（途中と両端）の点のタグ`barrier`の値（2つ以上あれば全部を`domain/attributes.py: VALUE_SEPARATOR`でつなぐ）。
    barrier: Mapped[str | None] = mapped_column(String, nullable=True)


class EdgeDismountPointRow(_EdgeKey, Base):
    """区間の上の、自転車を降りるか通れない点と、その種類（`domain/hard_spots.py: DISMOUNT_POINTS`）の組。1つの点は、当たる種類の数だけ
    行を持ち、端を接する区間のどちらにも乗る。"""

    __tablename__ = "edge_dismount_points"
    __table_args__ = (_edge_key("edge_dismount_points"),
                      _vocabulary_check("edge_dismount_points", "kind", frozenset(DISMOUNT_POINTS)),
                      CheckConstraint("position BETWEEN 0 AND 1", name="edge_dismount_points_position_share"), {"info": DERIVED})

    osm_node_id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    #: 区間の形の始まりからの長さの、区間の長さに対する割合。
    position: Mapped[float] = mapped_column(REAL, nullable=False)
    kind: Mapped[str] = mapped_column(String, primary_key=True)


class EdgePremisesRow(_EdgeKey, Base):
    """施設の敷地（`domain/premises.py`）の中にあって外す区間と、その敷地。外す区間だけが行を持ち、いくつもの敷地に
    入る区間は、有料の敷地、無ければ一番小さい敷地を持つ。"""

    __tablename__ = "edge_premises"
    __table_args__ = (_edge_key("edge_premises"), {"info": DERIVED})

    #: 敷地の生データ（ソース`osm_premises`）の`natural_key`。
    premises_key: Mapped[str] = mapped_column(String, nullable=False)


def _minutes_check(table: str, start: str, end: str) -> CheckConstraint:
    """時間の欄（0:00からの分）の制約。両端がそろい、始まりは0〜1439、終わりは1〜1440で、両端が同じでない。"""
    return CheckConstraint(
        f"({start} IS NULL) = ({end} IS NULL) AND {start} BETWEEN 0 AND {MINUTES_PER_DAY - 1}"
        f" AND {end} BETWEEN 1 AND {MINUTES_PER_DAY} AND {start} <> {end}", name=f"{table}_{start}_minutes")


def _month_day_check(table: str, start: str, end: str) -> CheckConstraint:
    """期間の欄（月日の数。MMDD）の制約。両端がそろい、どちらもある月日（2月は29日まで）。"""
    def valid(column: str) -> str:
        return (f"{column} / 100 BETWEEN 1 AND 12 AND {column} % 100 BETWEEN 1 AND"
                f" (ARRAY[31,29,31,30,31,30,31,31,30,31,30,31])[{column} / 100]")
    return CheckConstraint(f"({start} IS NULL) = ({end} IS NULL) AND {valid(start)} AND {valid(end)}",
                           name=f"{table}_{start}_month_day")


class TrafficRegulationKindRow(Base):
    """規制の種類1つ（`domain/traffic_regulation.py: REGULATION_SPECS`の行）。照合の段が作り直しのたびに宣言から全部の種類を書く。

    規制と当たりの表は種類をこの表への外部キーで縛るので、種類を足しても表の定義（検査の制約）は変わらない。
    """

    __tablename__ = "traffic_regulation_kinds"
    __table_args__ = (
        _vocabulary_check("traffic_regulation_kinds", "place", frozenset(place.value for place in RegulationPlace)),
        CheckConstraint(f"place = '{RegulationPlace.EDGE.value}' OR directed", name="traffic_regulation_kinds_directed_off_edge"),
        # 当たりの表が（種類・当たる場所・向きを持つか）の組を外部キーで指すための鍵。
        UniqueConstraint("kind", "place", "directed", name="traffic_regulation_kinds_kind_place_directed_key"),
        {"info": DERIVED},
    )

    #: 規制の種類（`domain/traffic_regulation.py: RegulationKind`）。
    kind: Mapped[str] = mapped_column(String, primary_key=True)
    #: 当たる場所（`domain/traffic_regulation.py: RegulationPlace`）。
    place: Mapped[str] = mapped_column(String, nullable=False)
    #: 区間の片方の向きにだけ効くか。
    directed: Mapped[bool] = mapped_column(Boolean, nullable=False)


class TrafficRegulationRow(Base):
    """区間に当てた交通規制1件（JARTIC の配布の規制か、OSM のタグから作った規制）。条件の組は`TrafficRegulationSlotRow`が持ち、組を持たない規制は毎日いつでも全部の車両に効く
    （`domain/traffic_regulation.py`）。"""

    __tablename__ = "traffic_regulations"
    __table_args__ = (
        _vocabulary_check("traffic_regulations", "shape", frozenset(shape.value for shape in RegulationShape)),
        _vocabulary_check("traffic_regulations", "source", frozenset(source.value for source in RegulationSource)),
        # 当たりの表が種類を写し、規制と種類の組を外部キーで指すための鍵。
        UniqueConstraint("regulation_id", "kind", name="traffic_regulations_regulation_id_kind_key"),
        {"info": DERIVED},
    )

    regulation_id: Mapped[str] = mapped_column(String, primary_key=True)
    #: 規制の種類（`traffic_regulation_kinds`）。
    kind: Mapped[str] = mapped_column(String, ForeignKey("traffic_regulation_kinds.kind"), nullable=False)
    #: 配布の形（`domain/traffic_regulation.py: RegulationShape`）。
    shape: Mapped[str] = mapped_column(String, nullable=False)
    #: 出どころ（`domain/traffic_regulation.py: RegulationSource`）。ルートと所要時間は OSM の規制だけを読む。
    source: Mapped[str] = mapped_column(String, nullable=False)


class TrafficRegulationSlotRow(Base):
    """交通規制の条件の組1つ（`domain/traffic_regulation.py: RegulationSlot`の欄）。欄の無いものはNULL。"""

    __tablename__ = "traffic_regulation_slots"
    __table_args__ = (
        CheckConstraint("slot >= 1", name="traffic_regulation_slots_slot_range"),
        _minutes_check(__tablename__, "hours_from", "hours_to"),
        _minutes_check(__tablename__, "except_hours_from", "except_hours_to"),
        _month_day_check(__tablename__, "period_from", "period_to"),
        _month_day_check(__tablename__, "except_period_from", "except_period_to"),
        CheckConstraint(f"days BETWEEN 1 AND {DAYS_MAX}", name="traffic_regulation_slots_days_known"),
        CheckConstraint(f"except_days BETWEEN 1 AND {DAYS_MAX}", name="traffic_regulation_slots_except_days_known"),
        {"info": DERIVED},
    )

    regulation_id: Mapped[str] = mapped_column(
        String, ForeignKey("traffic_regulations.regulation_id", ondelete="CASCADE"), primary_key=True)
    #: 組の番号（規制ごとに1から）。
    slot: Mapped[int] = mapped_column(SmallInteger, primary_key=True, autoincrement=False)
    applies_to_bicycles: Mapped[bool] = mapped_column(Boolean, nullable=False)
    hours_from: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    hours_to: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    days: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    period_from: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    period_to: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    except_hours_from: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    except_hours_to: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    except_days: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    except_period_from: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    except_period_to: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)


class EdgeTrafficRegulationRow(Base):
    """道路網に当たった交通規制。当たる場所（`domain/traffic_regulation.py: RegulationPlace`）と向きと出る区間の組ごとに1行で、
    規制が当たった所だけが行を持つ。種類ごとの当たる場所と向きを持つかは、種類の表（`traffic_regulation_kinds`）への外部キーが縛る。"""

    __tablename__ = "edge_traffic_regulations"
    __table_args__ = (
        _edge_key(__tablename__),
        ForeignKeyConstraint(["exit_osm_way_id", "exit_segment_index"], ["road_edges.osm_way_id", "road_edges.segment_index"],
                             ondelete="CASCADE", name="edge_traffic_regulations_exit_edge_fkey"),
        ForeignKeyConstraint(["regulation_id", "kind"], ["traffic_regulations.regulation_id", "traffic_regulations.kind"],
                             ondelete="CASCADE", name="edge_traffic_regulations_regulation_fkey"),
        ForeignKeyConstraint(["kind", "place", "directed"], ["traffic_regulation_kinds.kind", "traffic_regulation_kinds.place",
                                                             "traffic_regulation_kinds.directed"],
                             name="edge_traffic_regulations_kind_place_fkey"),
        CheckConstraint(f"(place = '{RegulationPlace.TURN.value}' OR exit_osm_way_id IS NULL)"
                        " AND (exit_osm_way_id IS NULL) = (exit_segment_index IS NULL)",
                        name="edge_traffic_regulations_exit_only_for_turn"),
        UniqueConstraint("osm_way_id", "segment_index", "regulation_id", "place", "forward", "exit_osm_way_id",
                         "exit_segment_index", name="edge_traffic_regulations_hit_key", postgresql_nulls_not_distinct=True),
        {"info": DERIVED},
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    #: 当たった区間（曲がる所なら入る区間）。
    osm_way_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    segment_index: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    regulation_id: Mapped[str] = mapped_column(String, nullable=False)
    #: 規制の種類（`traffic_regulations.kind`の写し）。
    kind: Mapped[str] = mapped_column(String, nullable=False)
    #: 当たる場所（`domain/traffic_regulation.py: RegulationPlace`）。
    place: Mapped[str] = mapped_column(String, nullable=False)
    #: 規制が効く向き。区間の形の向き（始点→終点）に通るときに効くなら真、逆に通るときなら偽。両向きに効く当たりは値が無い。
    forward: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    #: 向きを持つ当たりか（`forward`から DB が計算する。種類の表への外部キーが、種類の向きを持つかと照らす）。
    directed: Mapped[bool] = mapped_column(Boolean, Computed("forward IS NOT NULL", persisted=True))
    #: 出る区間。曲がる所（`place`が`turn`）だけが持ち、持たない曲がる所の当たりは入る区間だけを指す。
    exit_osm_way_id: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    exit_segment_index: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)


class WayDirectionRow(_WayKey, Base):
    """道1本の性質（通行方向・上下線分離）。区間粒度の対応物を持たない。道ごとに1行。"""

    __tablename__ = "way_directions"
    __table_args__ = (_vocabulary_check("way_directions", "direction", DIRECTIONS), {"info": DERIVED})

    #: 通行方向（forward/backward/both）。タグからの判断なので、生データではなくここに置く。
    #: 探索が有向グラフをメモリ上で組むときに、逆向きの枝を作ってよいかを決める。
    direction: Mapped[str] = mapped_column(String, nullable=False)

    #: 上下線が分かれた道の片側か。
    divided: Mapped[bool] = mapped_column(Boolean, nullable=False)


class WayBicycleRouteRow(_WayKey, Base):
    """道が入っている自転車ルートの関係。関係に入った道だけが行を持つ（行と列が無いときの意味は
    docs/modules/backend/static-road-attributes.md「値が無ければNULL」）。"""

    __tablename__ = "way_bicycle_routes"
    __table_args__ = ({"info": DERIVED},)

    #: 道の自分のルートと束ねる親（`domain/bicycle_routes.py`の決まりの言葉）の関係の id（昇順）。
    route_relation_ids: Mapped[list[int]] = mapped_column(ARRAY(BigInteger), nullable=False)
    #: 自分のルートと束ねる親の種類（`network`）の全部（`domain/attributes.py: VALUE_SEPARATOR`でつなぐ）。
    route_network: Mapped[str | None] = mapped_column(String, nullable=True)
    #: 入っている関係ごとの名前（`name`。`route_relation_ids`と同じ並びで、名前の無い関係の要素は値が無い）。
    route_names: Mapped[list[str | None]] = mapped_column(ARRAY(String), nullable=False)
    #: 自分のルートに自転車のルートがあるか。
    in_bicycle_route: Mapped[bool] = mapped_column(Boolean, nullable=False)
    #: 自分のルートに MTB のルートがあるか。
    in_mtb_route: Mapped[bool] = mapped_column(Boolean, nullable=False)


class NodeKindRow(Base):
    """種別（信号・横断歩道・車止め・コンビニ等）の付いたノード。グラフの頂点でない点も持つ。"""

    __tablename__ = "node_kinds"
    __table_args__ = (
        _vocabulary_check("node_kinds", "kind", NODE_KINDS),
        # 点のタイルは、種別の付いた点だけを範囲で引く（ノードの生データの大半は種別を持たない）。
        Index("idx_node_kinds_geom", "geom", postgresql_using="gist"),
        {"info": DERIVED},
    )

    osm_node_id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    #: 分類器が付けた種別。
    kind: Mapped[str] = mapped_column(String, nullable=False)
    #: ノードの生データの位置。
    geom: Mapped[object] = mapped_column(Geometry("POINT", srid=4326, spatial_index=False), nullable=False)


class SignalPlaceRow(Base):
    """信号の交差点（信号の点を較正値`stop.cluster_distance_m`でまとめた場所）。交差点の段（`batch/derive_nodes.py`）が書く。"""

    __tablename__ = "signal_places"
    __table_args__ = ({"info": DERIVED},)

    place_id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    #: 場所の信号の点の重心。地図の信号の点はここに出す。
    geom: Mapped[object] = mapped_column(Geometry("POINT", srid=4326, spatial_index=False), nullable=False)


class SignalPlaceNodeRow(Base):
    """信号の交差点に入る点（グラフの頂点も、種別の付いた点も）。点ごとに1行。

    場所の信号の点から較正値`signal.match_radius_m`以内の点で、2つの場所に入る点は一番近い信号の点の場所に入る。曲がる所の信号
    （道路網の配列の頂点）・種別の信号の読み替え（`domain/traffic.py: stop_kind_sql`）・数の段の信号の止まる場所が読む。
    """

    __tablename__ = "signal_place_nodes"
    __table_args__ = ({"info": DERIVED},)

    osm_node_id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    place_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("signal_places.place_id", ondelete="CASCADE"), nullable=False)


class StopPlaceNodeRow(Base):
    """停止要因の場所の中にある頂点と、その場所の数える種別（`domain/traffic.py: POI_COUNT_KINDS`のキー）。頂点と種別の組ごとに1行。

    区間の停止要因の数（`edge_counts`）を決めたのと同じ場所の内側を持つ。
    """

    __tablename__ = "stop_place_nodes"
    __table_args__ = (_vocabulary_check("stop_place_nodes", "count_kind", frozenset(POI_COUNT_KINDS)), {"info": DERIVED})

    osm_node_id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    count_kind: Mapped[str] = mapped_column(String, primary_key=True)


class AddressAreaRow(Base):
    """住所の区画1つ（都道府県・市区町村・区・大字/町・丁目/字）。アドレス・ベース・レジストリから作る
    （`batch/derive_addresses.py`）。表示の名前（全名・辺り）は持たず、`parent_id`をたどって組み立てる。"""

    __tablename__ = "address_areas"
    __table_args__ = (
        _vocabulary_check("address_areas", "level", frozenset(ADDRESS_AREA_LEVELS)),
        CheckConstraint("(level = 'prefecture') = (parent_id IS NULL)", name="address_areas_root_is_prefecture"),
        # 境界の中の代表点で区画を探す（境界と区画の結び付け）。
        Index("idx_address_areas_geom", "geom", postgresql_using="gist"),
        {"info": DERIVED},
    )

    #: 都道府県・市区町村・区は全国地方公共団体コード（6桁）、町字はそれに町字ID（7桁）をつないだもの。ABR に大字自身の
    #: 行が無い大字は、子の町字IDの頭4桁に`000`をつないだもの（大字自身の行の町字IDの形）。
    area_id: Mapped[str] = mapped_column(String, primary_key=True)
    #: 1つ粗い区画。丁目・字 → 大字（大字の無い字は市区町村か区）→ 区か市区町村 → 政令市 → 都道府県。都道府県はNULL。
    parent_id: Mapped[str | None] = mapped_column(String, ForeignKey("address_areas.area_id"), nullable=True)
    level: Mapped[str] = mapped_column(String, nullable=False)
    #: 自分の段の名前だけ（「西新宿」「二丁目」）。
    name: Mapped[str] = mapped_column(String, nullable=False)
    #: 代表点。大字自身の行の無い大字は子の代表点の重心。
    geom: Mapped[object] = mapped_column(Geometry("POINT", srid=4326, spatial_index=False), nullable=False)


class AddressSearchKeyRow(Base):
    """住所の区画を引く鍵（表記の揺れを除いた形。`domain/address_area.py: standardize_address`）。1つの区画が書き始める段の
    違う別形を何本も持つ。主キーの索引で等号と前方一致の両方を引く（照合順序`C`）。"""

    __tablename__ = "address_search_keys"
    __table_args__ = (
        # 続きを引くとき、長さごとの件数を数えて短い鍵から引く。
        Index("idx_address_search_keys_continuable", func.length(column("key")), "key",
              postgresql_where=text(CONTINUABLE_KEY_SQL)),
        {"info": DERIVED},
    )

    key: Mapped[str] = mapped_column(String(collation="C"), primary_key=True)
    area_id: Mapped[str] = mapped_column(String, ForeignKey("address_areas.area_id"), primary_key=True)
    #: 続き（打ちかけの語を頭に持つ区画）に使う鍵か。大字・町の段までの区画の鍵が真。
    continuable: Mapped[bool] = mapped_column(Boolean, nullable=False)


class AddressBlockRow(Base):
    """住所の区画（丁目・字か大字・町）の中の街区1つ。住居表示の区域はアドレス・ベース・レジストリの街区、それ以外の区域は
    街区レベル位置参照情報の地番から作る（`batch/derive_addresses.py`）。番地まで打った入力が、区画の鍵と番号で引く。"""

    __tablename__ = "address_blocks"
    __table_args__ = (
        _vocabulary_check("address_blocks", "kind", frozenset(BLOCK_KINDS)),
        {"info": DERIVED},
    )

    area_id: Mapped[str] = mapped_column(String, ForeignKey("address_areas.area_id"), primary_key=True)
    #: 街区符号か地番（配布の表記のまま。「8」「123」「乙45」）。
    number: Mapped[str] = mapped_column(String(collation="C"), primary_key=True)
    #: 住居表示の街区（`residential`）か地番（`parcel`）。表示名で番号の後ろに付ける語が決まる（`BLOCK_KINDS`）。
    kind: Mapped[str] = mapped_column(String, nullable=False)
    #: 代表点。
    geom: Mapped[object] = mapped_column(Geometry("POINT", srid=4326, spatial_index=False), nullable=False)


class PlaceRow(Base):
    """名前のある地点1つ。地点の生データ（Overture の地点・国の文化財の建造物）から、近くの同じ店をまとめたあとの地点
    （`batch/derive_places.py`）。立ち寄り先は、このうち群（`place_group`）を持つ行。

    列が空のときの意味は docs/modules/backend/static-road-attributes.md「値が無ければNULL」。

    **OpenStreetMap由来の値（最寄りの道・道へ寄せた座標）を持たない**——ODbLの共有の義務が表にかかる。
    経由地へ寄せるのは要求のたびに計算する。出どころの違う地点（文化財の一覧等）も同じ表へ、`source`で分けて入れる。
    """

    __tablename__ = "places"
    __table_args__ = (
        _vocabulary_check("places", "source", frozenset({Source.OVERTURE_PLACE, Source.BUNKA_HERITAGE})),
        _vocabulary_check("places", "place_group", frozenset(StopPlaceGroup)),
        CheckConstraint("confidence BETWEEN 0 AND 1", name="places_confidence_is_ratio"),
        # チェーンの鍵の語彙は並べない——チェーンの語（`domain/stop_place.py: CHAIN_WORDS`）を足すたびに本番の表の制約を
        # 変えることになる。
        CheckConstraint(f"chain <> '' AND chain <> '{BRAND_CHAIN_PREFIX}'", name="places_chain_not_empty"),
        CheckConstraint("address <> ''", name="places_address_not_empty"),
        # 寺社の群は文化財の一覧からだけ出す（`domain/stop_place.py`の頭の docstring）。素の`=`では群が NULL の行が素通りする。
        CheckConstraint(f"coalesce(place_group = '{StopPlaceGroup.TEMPLE_SHRINE}', false) = (source = '{Source.BUNKA_HERITAGE}')",
                        name="places_temple_shrine_from_heritage"),
        # 地図の点のタイルが範囲で引く。タイルは群を持つ行だけを読むので、群の無い行を索引に入れない。
        Index("idx_places_grouped_geom", "geom", postgresql_using="gist", postgresql_where=text(grouped_place_sql())),
        # 地点の検索が、群の語でその群の行だけを近い順と円の中で引く（`infrastructure/facility_search.py: _SEARCH_SQL`）。群の列の
        # B-tree の索引は張らない（群の店を全部引いてから並べる計画になる）。群の列を GiST に入れるのに`btree_gist`が要る。
        Index("idx_places_group_geom", "place_group", "geom", postgresql_using="gist",
              postgresql_where=text(grouped_place_sql())),
        # 地点の検索が、名前の部分一致（3文字以上）・名前の頭の一致（1〜2文字。照合順序`C`の範囲で引く）・チェーンで引く
        # （`infrastructure/facility_search.py: _SEARCH_SQL`）。部分一致の索引は3文字の組で引くので、3文字に満たない語には効かない。
        Index("idx_places_search_name_trgm", "search_name", postgresql_using="gin",
              postgresql_ops={"search_name": "gin_trgm_ops"}),
        Index("idx_places_search_name_prefix", text('search_name COLLATE "C"')),
        Index("idx_places_chain", "chain", postgresql_where=column("chain").isnot(None)),
        {"info": DERIVED},
    )

    #: 地点を入れたソース（`source_features.source`と同じ綴り）。
    source: Mapped[str] = mapped_column(String, primary_key=True)
    #: そのソースでの識別子（Overtureの地点のID・まとめた文化財の鍵等）。
    source_key: Mapped[str] = mapped_column(String, primary_key=True)
    name: Mapped[str] = mapped_column(String, nullable=False)
    #: 名前の表記の揺れを除いた形（`domain/stop_place.py: normalized_sql`）。地点の検索が引く。
    search_name: Mapped[str] = mapped_column(String, nullable=False)
    place_group: Mapped[str | None] = mapped_column(String, nullable=True)
    #: 同じチェーンかを比べるだけの鍵で、表示しない（`domain/stop_place.py: chain_sql`）。地点の検索がチェーンの語で引く。
    chain: Mapped[str | None] = mapped_column(String, nullable=True)
    #: Overture の分類の道筋（上の段から下の段への語の並び）。地点の検索が、検索に出さない分類と照らす。
    categories: Mapped[list[str] | None] = mapped_column(ARRAY(String), nullable=True)
    #: 外の地図の検索に渡す住所（`domain/stop_place.py: address_sql`）。
    address: Mapped[str | None] = mapped_column(String, nullable=True)
    #: 地点が実在する見込み（0〜1）。地図で重なった点のどれを残すかに使う。
    confidence: Mapped[float] = mapped_column(REAL, nullable=False)
    #: 辺り（市区町村から字・丁目まで。位置を含む小地域の境界の名前）。地点の検索が名前に添え、同じ名前の店を見分ける。
    area: Mapped[str | None] = mapped_column(String, nullable=True)
    geom: Mapped[object] = mapped_column(Geometry("POINT", srid=4326, spatial_index=False), nullable=False)
