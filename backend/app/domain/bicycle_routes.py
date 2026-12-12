"""OSM の自転車ルートの関係の入れ子の読み方。取込（どの子を採るか）と派生（どの子の道を親のルートに数えるか）が同じ判断を使う。

ルートの関係（`type=route`）は区間のルートの関係を入れ子に持てて、区間を束ねる親には`type=superroute`もある
（https://wiki.openstreetmap.org/wiki/Relation:superroute ）。子のうち乗り物（`route`か`proposed:route`）を持つものは自分の性質を
持つ別のルートで、親の性質を受け継がない。持たない子（ルートの関係の形で、`state`だけを持つ部分の関係も含む）は親のルートの一部で、
親の乗り物を受け継ぐ。ルートの関係の形でない子（`type=multipolygon`・`site`等）は、ルートの道を束ねるものではないのでたどらない。
"""

from collections.abc import Mapping

from app.domain.material_sql import sql_literals

#: 関係の乗り物のタグ。
ROUTE_TAG = "route"
#: 計画中のルートの乗り物を、接頭辞で書くタグ（https://wiki.openstreetmap.org/wiki/Key:state ）。
PROPOSED_ROUTE_TAG = "proposed:route"
#: 関係を、自分の性質を持つルートにするタグ（乗り物）。
ROUTE_TAGS = (ROUTE_TAG, PROPOSED_ROUTE_TAG)
#: 今ある自転車ルートと MTB のルートの乗り物の値。材料はこの2つを分けて持つ。
BICYCLE = "bicycle"
MTB = "mtb"
#: 親のルートの一部としてたどる子の`type`（無い子もたどる）。
ROUTE_PART_TYPES = ("route", "superroute")


def is_route_part(tags: Mapping[str, str]) -> bool:
    """タグ`tags`の入れ子の子が、親のルートの一部か。"""
    return not any(key in tags for key in ROUTE_TAGS) and tags.get("type", ROUTE_PART_TYPES[0]) in ROUTE_PART_TYPES


def route_part_sql(tags: str) -> str:
    """`is_route_part`の SQL（`tags`は jsonb の式）。"""
    return (f"(NOT {tags} ?| ARRAY[{sql_literals(ROUTE_TAGS)}]"
            f" AND coalesce({tags}->>'type' IN ({sql_literals(ROUTE_PART_TYPES)}), true))")
