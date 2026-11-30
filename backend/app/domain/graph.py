import re
from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class LeanEdge:
    """経路探索の基本単位となる、方向を持つ道路区間。A→BとB→Aは別の枝として扱う。

    確定した経路の区間の分だけ、道路網の配列の行から作る（探索は区間の番号で動き、このオブジェクトを作らない）。

    路面・標高・交通量といった評価の材料はここへ持たせない（道路網そのものの表現に限る）。
    """

    edge_id: str
    from_node_id: str
    to_node_id: str
    geometry: list[list[float]]
    distance_m: float
    osm_way_id: int
    segment_index: int
    forward: bool
    # 走る向きに並べた断面の点の`(道の長さに対する位置（始まりが0、終わりが1）, 標高（m。値が無ければNone）)`。形と同じく
    # 表示の線の形（ルートの線の点の標高）で、評価の材料ではない。標高の無い区間は空。
    profile: tuple[tuple[float, float | None], ...] = ()


def node_key(osm_node_id: int) -> str:
    """グラフ上のノードの識別子。OSMのノードidから決まるため、同じ交差点は常に同じ鍵。"""
    return f"osm-node-{osm_node_id}"


def edge_id_of(osm_way_id: int, segment_index: int, forward: bool) -> str:
    """グラフ上の有向な枝の識別子。DBは向きを持たないので、ここだけが向きを名前へ入れる。"""
    return f"way-{osm_way_id}-seg{segment_index}-{'fwd' if forward else 'bwd'}"


_EDGE_ID_PATTERN = re.compile(r"^way-(?P<way>\d+)-seg(?P<segment>\d+)-(?P<direction>fwd|bwd)$")


def parse_edge_id(key: str) -> tuple[int, int, bool] | None:
    """`edge_id_of`の逆（`(osm_way_id, segment_index, forward)`）。形が違えばNone。"""
    match = _EDGE_ID_PATTERN.match(key)
    if match is None:
        return None
    return int(match["way"]), int(match["segment"]), match["direction"] == "fwd"


#: 路面タイルのフィーチャーの鍵（同じ道の続いた区間）の形。`edge_id_of`と違い向きを持たない——タイルの線は区間を往復で
#: 共有する。
_FEATURE_KEY_PATTERN = re.compile(r"^(?P<way>\d+)-(?P<first>\d+)(?:-(?P<last>\d+))?$")


def feature_key_of(osm_way_id: int, first_segment: int, last_segment: int) -> str:
    """道`osm_way_id`の区間`first_segment`から`last_segment`までをつないだフィーチャーの鍵。1区間なら`道-区間`。"""
    if first_segment == last_segment:
        return f"{osm_way_id}-{first_segment}"
    return f"{osm_way_id}-{first_segment}-{last_segment}"


#: 鍵が持てる道の番号（DBの`bigint`）と区間の番号（`smallint`）の上限。外れた番号は、配列の鍵の整数へ詰めると別の道の区間に
#: 重なる。
_MAX_WAY_ID = 2**63 - 1
_MAX_SEGMENT_INDEX = 2**15 - 1


def parse_feature_key(key: str) -> tuple[int, int, int] | None:
    """`feature_key_of`の逆（`(osm_way_id, 始まりの区間, 終わりの区間)`）。形が違うか、道・区間の番号がDBの型に収まらないか、
    終わりが始まりより前ならNone。"""
    match = _FEATURE_KEY_PATTERN.match(key)
    if match is None:
        return None
    way, first = int(match["way"]), int(match["first"])
    last = first if match["last"] is None else int(match["last"])
    if way > _MAX_WAY_ID or last > _MAX_SEGMENT_INDEX or first > last:
        return None
    return way, first, last


