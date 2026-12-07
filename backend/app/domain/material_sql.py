"""材料の値をSQLで導出する式の、単一の情報源。

材料が何から導かれるかはdomainの知識のため、式をここに置く。同じ判定式を呼び出し側ごとに
独立して書くとドリフトするため、ここへ集約する。表を読む文（生データの表から`w`を作る副問い合わせ等）は
実行する層が持ち、ここは別名の列に対する式だけを持つ。

式はテーブルのエイリアスを固定で参照する。FROM句は読み出し側が組み立てる（`em`・`wm`は
`infrastructure/material_joins.py: material_from_clause`が、式が読む列を持つ派生の表を結んで与える）:

| 別名 | 何 |
|---|---|
| `w` | 道の生データ（`infrastructure/source_models.py: ways_source_sql`。タグは`w.tags`、`highway`・`surface`は列としても出す） |
| `re` | `road_edges`（区間の形） |
| `em` | 区間に付く値（主キーが区間の鍵の派生の表の列） |
| `wm` | 道1本に付く値（主キーが道の鍵の派生の表の列） |

**値が無ければNULL**（NULLの意味は`docs/modules/backend/static-road-attributes.md`「値が無ければNULL」）。真偽の材料の
「タグが無い」は別で、道の行があれば非該当（false）になる（`tag_absent_is_false_sql`）。
"""

import re
from collections.abc import Iterable

from app.domain.traffic import poi_count_column


#: 式の中の別名の参照（`別名.`）。
_ALIAS_REFERENCE = re.compile(r"(?<![\w.])([a-z_]+)\.(?=[a-z_])")


def reads_way_only(expression: str) -> bool:
    """式が別名`w`（道の生データ）のほかを読まないか。そうなら値は道1本ごとに決まり、派生の段の表を待たずに求められる。"""
    return set(_ALIAS_REFERENCE.findall(expression)) <= {"w"}


def normalized_tag_sql(tag: str) -> str:
    """`tags`JSONBの1キーを正規化して参照する式（小文字化・前後空白除去）。"""
    return f"lower(btrim(w.tags->>'{tag}'))"


def positive_integer_tag_sql(tag: str) -> str:
    """数値タグ（maxspeed/lanes等）を、数値としてパースでき0より大きい場合のみ
    値を持つ式として参照する（0以下・非数値・整数の列に入らない桁はNULL＝未取得と同じ扱い）。

    `integer`へ入らない値を変換すると文全体が落ち、誤ったタグの道1本が範囲の読み出しを止めるので、範囲を先に見る。
    `AND`は評価の順を約束しないため、数値への変換は形を見た`CASE`の内側でだけ行う。"""
    raw = f"btrim(w.tags->>'{tag}')"
    truncated = f"trunc({raw}::numeric)"
    return (
        f"CASE WHEN {raw} ~ '^[0-9]+(\\.[0-9]+)?$' THEN "
        f"CASE WHEN {truncated} BETWEEN 1 AND 2147483647 THEN {truncated}::integer END END"
    )


HIGHWAY_SQL = "w.highway"
SURFACE_NORMALIZED_SQL = "lower(btrim(w.surface))"
TRACKTYPE_NORMALIZED_SQL = normalized_tag_sql("tracktype")


def sql_literals(values: Iterable[str]) -> str:
    """文字列の並びを、`IN (...)`・`ARRAY[...]`へ並べるSQLの文字列リテラルの列にする（引用符はエスケープする）。"""
    return ", ".join("'" + value.replace("'", "''") + "'" for value in values)


def like_escaped_sql(text_expr: str) -> str:
    """文字列のSQL式`text_expr`の`%`・`_`・`\\`を、`LIKE`の型の中で文字として当たる形にするSQL式（エスケープ文字は既定の`\\`）。"""
    return f"replace(replace(replace({text_expr}, '\\', '\\\\'), '%', '\\%'), '_', '\\_')"


SMOOTHNESS_NORMALIZED_SQL = normalized_tag_sql("smoothness")
MAXSPEED_KMH_CASE_SQL = positive_integer_tag_sql("maxspeed")
LANES_COUNT_CASE_SQL = positive_integer_tag_sql("lanes")
LIT_NORMALIZED_SQL = normalized_tag_sql("lit")
TUNNEL_NORMALIZED_SQL = normalized_tag_sql("tunnel")
BRIDGE_NORMALIZED_SQL = normalized_tag_sql("bridge")
MOTOR_VEHICLE_NORMALIZED_SQL = normalized_tag_sql("motor_vehicle")
BICYCLE_NORMALIZED_SQL = normalized_tag_sql("bicycle")

# 自転車インフラ系材料（highway_is_cycleway以外）が参照するcyclewayタグの完全な集合。
CYCLEWAY_TAG_NAMES = ("cycleway", "cycleway:left", "cycleway:right", "cycleway:both")
# 上記いずれかに値があるかを見るARRAY式（どのタグにも値が無い場合のみ欠損）。
_CYCLEWAY_TAGS_ARRAY_SQL = "ARRAY[" + ", ".join(normalized_tag_sql(tag) for tag in CYCLEWAY_TAG_NAMES) + "]"


def tag_absent_is_false_sql(condition: str) -> str:
    """タグが無ければ非該当（false）。`w`の行が無ければ不明（NULL）——行が無い区間はありうる。
    `road_edges.osm_way_id`の外部キーは`road_ways`へ向き、道の生データへは向かないため、取込で消えた道を、
    派生を作り直すまでの区間が指し続ける。"""
    return f"CASE WHEN w.osm_way_id IS NOT NULL THEN COALESCE({condition}, false) END"


def tag_is_value_sql(tag: str, expected: str) -> str:
    return tag_absent_is_false_sql(f"{normalized_tag_sql(tag)} = '{expected}'")


def tag_note(tag: str, *values: str) -> str:
    """説明の文がタグの条件を指す書き方（`cycleway=share_busway・shared_lane`）。条件の式と同じ値から作る。"""
    return f"{tag}={'・'.join(values)}"


# 橋・トンネルとみなすのは、道が地面から浮いているか地中にある値だけ（値の意味は OSM wiki の
# Key:bridge・Key:tunnel）。地図の「橋・高架」「トンネル」と、勾配で地表を拾わない区間
# （`batch/derive_elevation.py` が両端だけを引く区間）が同じ道を指すよう、両方がここを読む。
# 建物の下の通路（building_passage）・道の下の水路（culvert）・水面すれすれの低い橋
# （low_water_crossing）は道が地表にあり、載っていない値も普通の道として扱う——知らない値を
# 構造物に入れると、地図に誤った橋・トンネルが出る。
BRIDGE_STRUCTURE_VALUES = ("yes", "viaduct", "cantilever", "covered", "suspension_bridge", "boardwalk")
TUNNEL_STRUCTURE_VALUES = ("yes", "avalanche_protector")
IS_BRIDGE_SQL = tag_absent_is_false_sql(f"{BRIDGE_NORMALIZED_SQL} IN ({sql_literals(BRIDGE_STRUCTURE_VALUES)})")
IS_TUNNEL_SQL = tag_absent_is_false_sql(f"{TUNNEL_NORMALIZED_SQL} IN ({sql_literals(TUNNEL_STRUCTURE_VALUES)})")


def cycleway_has_value_sql(*values: str) -> str:
    return tag_absent_is_false_sql(f"{_CYCLEWAY_TAGS_ARRAY_SQL} && ARRAY[{sql_literals(values)}]")


#: 自転車のためのタグの値。条件の式と説明の文の両方がここから作る。
CYCLEWAY_HIGHWAY = "cycleway"
CYCLEWAY_TRACK_VALUES = ("track",)
CYCLEWAY_LANE_VALUES = ("lane",)
CYCLEWAY_SHARED_VALUES = ("share_busway", "shared_lane")
_SHARED_PATH_HIGHWAYS = ("footway", "path")
_SHARED_PATH_BICYCLE = ("yes", "designated")

#: 車道と分けられた歩行者道のうち、自転車も通ってよい道（河川敷のサイクリングロード等）。
SHARED_PEDESTRIAN_PATH_SQL = (
    f"{HIGHWAY_SQL} IN ({sql_literals(_SHARED_PATH_HIGHWAYS)}) "
    f"AND {BICYCLE_NORMALIZED_SQL} IN ({sql_literals(_SHARED_PATH_BICYCLE)})"
)
#: `SHARED_PEDESTRIAN_PATH_SQL`の条件を説明の文で指す書き方。
SHARED_PEDESTRIAN_PATH_NOTE = f"{tag_note('highway', *_SHARED_PATH_HIGHWAYS)} かつ {tag_note('bicycle', *_SHARED_PATH_BICYCLE)}"


def poi_count_value_sql(kind: str) -> str:
    """停止要因POIの種別別の区間の件数（材料は1kmあたりにして持つ。`MaterialSpec.per_km`）。列がNULLなら値が無い＝欠損。"""
    return f"em.{poi_count_column(kind)}"


def landcover_value_sql(key: str) -> str:
    """区間単位の土地被覆。道1本の値へは落とさない——区間の値は全区間ぶん計算されており、
    落とす先は「同じ道の平均」でしかない（区間ごとの違いを消す）。"""
    return f"em.lc_{key}"


