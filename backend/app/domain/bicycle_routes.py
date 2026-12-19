"""OSM の自転車ルートの関係の読み方の決まり。取込の条件（どの関係を採るか）と派生の SQL（道がどのルートに入るか）が、ここの値と
判断から作る。

- ルート: `type`がルートの形（`route`・`superroute`）で、`route`が自転車・MTB の関係。`state=proposed`（標識がまだ無い）のものは
  道を入れない。
- ルートの一部: `type=route`で、`route`も`proposed:route`も無い関係。子として持つルートに属する。それ以外の子（`type=multipolygon`・
  `site`等や、ほかの乗り物のルート）はたどらない。`type`はどの関係にも要るタグで（https://wiki.openstreetmap.org/wiki/Relation ）、
  無い関係は何の関係か読めない。superroute はルートをまとめる親で、ルートと同じタグを持つ
  （https://wiki.openstreetmap.org/wiki/Relation:superroute ）ので、`route`の無い superroute は乗り物が読めず、一部にも親にもしない。
- 道の「自分のルート」: 道を直に持つか、一部を通して持つルート（いくつもありうる）。「束ねる親」: 自分のルートを子に持つルート
  （superroute の鎖。何段でも、輪は止める）。
"""

from collections.abc import Mapping

from app.domain.material_sql import sql_literals

#: 関係の乗り物のタグと、計画中のルートの乗り物を接頭辞で書くタグ（https://wiki.openstreetmap.org/wiki/Key:state ）。
ROUTE_TAG = "route"
PROPOSED_ROUTE_TAG = "proposed:route"
#: 今ある自転車ルートと MTB のルートの乗り物の値。材料はこの2つを分けて持つ。
BICYCLE = "bicycle"
MTB = "mtb"
#: ルートの形の`type`。ルートの一部は先頭（`route`）だけ。
ROUTE_TYPES = ("route", "superroute")


def is_route(tags: Mapping[str, str]) -> bool:
    """タグ`tags`の関係が、取込が採るルートか。"""
    return tags.get("type") in ROUTE_TYPES and tags.get(ROUTE_TAG) in (BICYCLE, MTB)


def is_route_part(tags: Mapping[str, str]) -> bool:
    """タグ`tags`の関係が、ルートの一部になりうるか。"""
    return tags.get("type") == ROUTE_TYPES[0] and ROUTE_TAG not in tags and PROPOSED_ROUTE_TAG not in tags


def takes_relation(tags: Mapping[str, str]) -> bool:
    """取込が自転車ルートのソースへ採る関係か。採った関係はどれも、`is_route`か`is_route_part`のどちらか一方に当たる——派生は
    `route`のある関係をルート、無い関係をルートの一部として読む。"""
    return is_route(tags) or is_route_part(tags)


def route_sql(tags: str) -> str:
    """取り込んだ関係が道を入れるルートかの SQL（`tags`は jsonb の式）。"""
    return f"({tags}->>'{ROUTE_TAG}' IN ({sql_literals((BICYCLE, MTB))}) AND {tags}->>'state' IS DISTINCT FROM 'proposed')"


def route_part_sql(tags: str) -> str:
    """取り込んだ関係が`is_route_part`に当たるかの SQL（`tags`は jsonb の式）。"""
    return f"(NOT {tags} ? '{ROUTE_TAG}')"
