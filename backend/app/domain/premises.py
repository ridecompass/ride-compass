"""施設の敷地の読み方の決まり。取込の条件（どの面を採るか）と派生の SQL（敷地の中のどの道を外すか）が、ここの値と判断から作る。

OSM では、部外者が通り抜けられないことは、敷地の面の種類（工場・学校・遊園地等）や料金（`fee=yes`）からしか読めないことが多い。中の道は
`highway=service`・`footway`だけ、門も`barrier=gate`だけで、道のタグからは外れないので、敷地の面から決める。

避ける種類は数え上げない。施設を表す鍵（`_SITE_KEYS`）を持つ面は、知らない種類でも避け、通り抜けられる種類（`_OPEN_KINDS`）と、施設の
敷地ではない囲み（`_NOT_SITES`）だけを除く（避ける種類を数え上げると、数え漏れた施設の中へ案内して門で行き止まりになる。除く種類の
数え漏れは、遠回りで済む）。

いくつもの敷地が重なる所は、有料の敷地があればそれで、無ければ一番小さい敷地で決める（工場や処理場の敷地の中に、無料の公園がある）。
通り抜けられる敷地も、そのために取り込む。

敷地の中でも、公道として描かれる道（`_THROUGH_HIGHWAYS`）と、自転車で通れると書かれた道は外さない（敷地の面は、中を横切る国道・県道も
囲む）。

面は、閉じた道（way）と、`type=multipolygon`の関係の外周から作る（https://wiki.openstreetmap.org/wiki/Relation:multipolygon ）。
"""

from collections.abc import Mapping

from app.domain.material_sql import normalized_tag_sql, sql_literals
from app.domain.traffic import BICYCLE_ALLOWED_VALUES, HIGHWAY_RANK

#: 施設の種類を表す鍵。
_SITE_KEYS = (
    "amenity", "tourism", "leisure", "military", "aeroway", "power", "man_made", "shop", "office", "club", "healthcare",
    "government", "craft", "industrial", "landuse",
)
#: 料金が書かれていなければ、誰でも通り抜けられる種類（公園・緑地・運動公園・自然保護区の仲間）。
_OPEN_KINDS: dict[str, tuple[str, ...]] = {
    "leisure": ("park", "garden", "nature_reserve", "recreation_ground", "common", "dog_park"),
    "landuse": ("recreation_ground", "village_green", "conservation"),
    "tourism": ("picnic_site", "viewpoint"),
}
#: ほかの施設の種類が書かれていなければ、誰でも通り抜けられる種類（鍵, 値）。運動公園にも、競馬場・サーキットにも付く。
_OPEN_ALONE = ("leisure", "sports_centre")
#: 施設の敷地ではない囲み（土地の使われ方・地形・構造物・道の付属・敷地の中の1つの設備）。料金（駐車の料金等）が書かれていても、
#: 敷地の入場料ではない。ほかの鍵が施設を表していれば、その面は敷地である（芝地とも書かれたゴルフ場等）。
_NOT_SITES: dict[str, frozenset[str]] = {
    "amenity": frozenset({"parking", "parking_space", "bicycle_parking", "motorcycle_parking", "toilets", "bench", "shelter",
                          "fountain", "bicycle_rental", "charging_station", "taxi"}),
    "leisure": frozenset({"pitch", "playground", "track", "picnic_table", "outdoor_seating", "bandstand", "resort"}),
    "tourism": frozenset({"artwork", "information"}),
    "landuse": frozenset({"residential", "farmland", "farmyard", "forest", "grass", "meadow", "orchard", "vineyard",
                          "greenhouse_horticulture", "allotments", "plant_nursery", "flowerbed", "basin", "reservoir",
                          "greenfield", "brownfield", "construction", "proposed", "railway", "highway", "traffic_island",
                          "地域熱供給"}),
    "man_made": frozenset({"island", "bridge", "tunnel", "pier", "breakwater", "groyne", "embankment", "dyke", "pipeline",
                           "cutline", "clearcut", "courtyard"}),
}
#: 敷地を面として描く関係の`type`。
_MULTIPOLYGON = "multipolygon"

#: 敷地の中でも通す、公道として描かれる道の`highway`の値。車の通る道の種別から構内の通路・駐車場の中の道（`service`）を除き、自転車道を
#: 足す（https://wiki.openstreetmap.org/wiki/Tag:highway%3Dcycleway は、自転車のための道と決めている）。
_THROUGH_HIGHWAYS = (frozenset(HIGHWAY_RANK) - {"service"}) | {"cycleway"}

#: 区間の線のうち敷地の面の内側にある長さの割合が、これを超えると敷地の中の道と数える。縁をなぞる道・門の外から入口に
#: 触れるだけの道を外さず、中を通る道を外す。
INSIDE_SHARE = 0.5


def takes_area(tags: Mapping[str, str], is_relation: bool) -> bool:
    """タグ`tags`の面（関係なら`is_relation`）が施設の敷地で、取込が敷地のソースへ採るか（通り抜けられる敷地も採る）。建物は敷地でない。"""
    if is_relation and tags.get("type") != _MULTIPOLYGON:
        return False
    if tags.get("building", "no") != "no":
        return False
    kinds = {key: tags[key] for key in _SITE_KEYS if key in tags}
    return (any(value not in _NOT_SITES.get(key, ()) for key, value in kinds.items())
            or (not kinds and tags.get("fee") == "yes"))


def paid_sql(tags: str) -> str:
    """敷地（`tags`は jsonb の式）が有料と書かれているかの SQL。"""
    return f"coalesce({tags}->>'fee' = 'yes', false)"


def open_kind_sql(tags: str) -> str:
    """敷地（`tags`は jsonb の式）が、料金を取らなければ通り抜けられる種類かの SQL。"""
    kinds = [f"coalesce({tags}->>'{key}' IN ({sql_literals(values)}), false)" for key, values in _OPEN_KINDS.items()]
    key, value = _OPEN_ALONE
    others = sql_literals(other for other in _SITE_KEYS if other != key)
    kinds.append(f"(coalesce({tags}->>'{key}' = '{value}', false) AND NOT {tags} ?| ARRAY[{others}])")
    return f"({' OR '.join(kinds)})"


def through_road_sql(highway: str, tags: str) -> str:
    """道（`highway`は種別の式、`tags`は jsonb の式）が、敷地の中でも外さない道かの SQL。"""
    return (f"(coalesce({highway} IN ({sql_literals(sorted(_THROUGH_HIGHWAYS))}), false)"
            f" OR coalesce({normalized_tag_sql('bicycle', tags)} IN ({sql_literals(sorted(BICYCLE_ALLOWED_VALUES))}), false))")
