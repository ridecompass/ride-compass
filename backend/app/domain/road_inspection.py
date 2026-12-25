"""道の小窓（地図の道を押すと出る）の中身: 押したフィーチャーの区間の行と、それをつないだ道の事実。

置いた道路網の配列を読んで見せる形にするだけで、置き場とタイルの中身を決めない。それらの中身を決めるコードはここへ置かない。
"""

from app.domain.road_features import parse_feature_key
from app.domain.road_network import RoadNetwork, edge_row_of, elevation_attribute, lean_edge_at
from app.domain.road_regulation_notes import regulation_notes_along
from app.domain.route import SectionFacts, facts_of_edges, merge_section_facts
from app.domain.route_line import concat_edge_geometries
from app.domain.route_road_classes import SegmentClassReader
from app.domain.strict_model import StrictModel


class RoadInspection(StrictModel):
    """道の窓（地図の道を押すと出る）。押した道の一次属性（OSMのタグ）と、押したフィーチャーの道の事実（区間が道路網に無ければ
    None）。"""

    highway: str
    tags: dict[str, str]
    section: SectionFacts | None


def feature_rows(network: RoadNetwork, key: str) -> list[int] | None:
    """鍵`key`（`feature_key_of`）の区間の行を、道を走れる向きに並べたもの。両向きに走れれば道の向き（OSMの点の順）、一方通行の
    逆向きにしか走れなければ逆向きの行を道の逆の順に。鍵の形が違うか、範囲の区間が配列に無いか、両方の向きが混ざればNone。
    鍵は区間の番号の上限まで範囲を書けるので、無い区間に当たったらその向きを読むのをやめる（引く数を道の区間の数で抑える）。"""
    parsed = parse_feature_key(key)
    if parsed is None:
        return None
    way, first, last = parsed
    segments = range(first, last + 1)
    for forward, order in ((True, segments), (False, reversed(segments))):
        rows: list[int] = []
        for segment in order:
            row = edge_row_of(network, way, segment, forward)
            if row is None:
                break
            rows.append(row)
        else:
            return rows
    return None


def feature_section(network: RoadNetwork, rows: list[int], classes: SegmentClassReader) -> SectionFacts:
    """区間の行`rows`（`feature_rows`）をつないだ道の事実。ルートの区間と同じ部品（`domain/route.py: facts_of_edges`・
    `merge_section_facts`）で作る。道の区分は、区間の行を昇順に切り出した`classes`から、時刻で変わる規制を見込まずに読む。
    台帳の写しの規制は、区間に当たったものを向きによらず全部出す。
    走る向きが決まらないので、続く坂は大きさだけにする。"""
    edges = [lean_edge_at(network, row) for row in rows]
    geometry, offsets, distances, grades = concat_edge_geometries(edges)
    position = {row: index for index, row in enumerate(classes.road.rows.tolist())}
    elevations = [elevation_attribute(network, row, edge.edge_id) for row, edge in zip(rows, edges, strict=True)]
    facts = merge_section_facts(facts_of_edges(
        edges, (geometry["coordinates"], distances, offsets, grades), elevations,
        [classes.values_at(position[row], None) for row in rows], regulation_notes_along(network, rows, directed=False),
    ))
    steepest = facts.sustained_gradient_percent
    return facts.model_copy(update={"sustained_gradient_percent": None if steepest is None else abs(steepest)})
