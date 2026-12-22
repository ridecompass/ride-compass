"""警察の台帳（JARTIC）の写しの交通規制を、地図の参考の層が道路網の区間に当てたとおりに描くフィーチャー。

ルートと所要時間は JARTIC の規制を読まない（`domain/traffic_regulation.py: RegulationSource`）。見せるだけで、規制が通る時刻に
効くかを判断しない——時間帯つきの規制もいつも描き、条件を文で出す。見せるのは普通自転車も対象の組を持つ規制だけ。
"""

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass

from app.domain.road_features import HIGHWAY_PROPERTY, ONE_WAY_AGAINST, ONE_WAY_ALONG, ONE_WAY_PROPERTY
from app.domain.traffic_regulation import RegulationKind, RegulationPlace, RegulationSlot, excepts_bicycles

#: タイルが規制の種類（`RegulationKind`の値）を載せるプロパティ。
REFERENCE_KIND_PROPERTY = "reference-kind"


@dataclass(frozen=True)
class ReferenceHit:
    """区間に当たった JARTIC の規制1件の当たり（曲がる所は入る区間）。`shape`は描く形（区間の線か、向きに通って着く端の点。経度・緯度の
    WKB）。`forward`は規制が効く向き（`edge_traffic_regulations.forward`）。`highway`は区間の道の種別（地図が、道を描く太さの外へ
    ずらして描くため）。"""

    regulation_id: str
    kind: RegulationKind
    place: RegulationPlace
    osm_way_id: int
    segment_index: int
    forward: bool | None
    highway: str | None
    shape: bytes


def reference_features(hits: Iterable[ReferenceHit], slots: Mapping[str, Sequence[RegulationSlot]]
                       ) -> tuple[list[str], list[bytes], dict[str, dict[str, str | float]]]:
    """参考の層のタイルのフィーチャーの鍵・形・プロパティ（`infrastructure/road_graph_repository.py: get_road_feature_tile_mvt`の引数）。
    いつでも普通自転車を対象にしない規制（`excepts_bicycles`）は描かない。曲がる所の規制は、
    出る区間ごとの当たりを入る区間の1つにまとめる。"""
    keys: list[str] = []
    shapes: list[bytes] = []
    values: dict[str, dict[str, str | float]] = {}
    for hit in hits:
        regulation_slots = slots.get(hit.regulation_id, ())
        key = f"{hit.regulation_id}/{hit.osm_way_id}/{hit.segment_index}"
        if excepts_bicycles(regulation_slots) or key in values:
            continue
        properties: dict[str, str | float] = {REFERENCE_KIND_PROPERTY: hit.kind.value}
        if hit.highway is not None:
            properties[HIGHWAY_PROPERTY] = hit.highway
        if hit.place is RegulationPlace.EDGE and hit.forward is not None:
            # 規制が効くのは`forward`の向きなので、通れるのはその逆。
            properties[ONE_WAY_PROPERTY] = ONE_WAY_AGAINST if hit.forward else ONE_WAY_ALONG
        keys.append(key)
        shapes.append(hit.shape)
        values[key] = properties
    return keys, shapes, values
