"""OSM の自転車ルートの関係の読み方の決まり。取込の条件（どの関係を採るか）、`source_profile.yaml`の確かめ、派生の SQL（道が
どのルートに入るか）が、ここの値と判断から作る。

- ルート: `route`が自転車・MTB の関係。`state=proposed`（標識がまだ無い）のものは道を入れない。
- ルートの一部: `route`も`proposed:route`も無く、`type`がルートの形（`route`・`superroute`）か無い関係。子として持つルートに
  属する。それ以外の子（`type=multipolygon`・`site`等や、ほかの乗り物のルート）はたどらない。
- 道の「自分のルート」: 道を直に持つか、一部を通して持つルート（いくつもありうる）。「束ねる親」: 自分のルートを子に持つルート
  （superroute の鎖。何段でも、輪は止める。https://wiki.openstreetmap.org/wiki/Relation:superroute ）。
"""

from collections.abc import Mapping
from typing import Any

from app.domain.material_sql import sql_literals

#: 関係の乗り物のタグと、計画中のルートの乗り物を接頭辞で書くタグ（https://wiki.openstreetmap.org/wiki/Key:state ）。
ROUTE_TAG = "route"
PROPOSED_ROUTE_TAG = "proposed:route"
#: 今ある自転車ルートと MTB のルートの乗り物の値。材料はこの2つを分けて持つ。
BICYCLE = "bicycle"
MTB = "mtb"
#: ルートの形の`type`。取込はこの形のルートを採り、ルートの一部もこの形（か`type`の無いもの）に限る。
ROUTE_TYPES = ("route", "superroute")
#: 取込が採るルートの条件（`source_profile.yaml`の`rows.any_of`の形）。
ROUTE_RELATION_RULES: list[dict[str, Any]] = [{"type": list(ROUTE_TYPES), ROUTE_TAG: [BICYCLE, MTB]}]


def route_sql(tags: str) -> str:
    """関係が道を入れるルートかの SQL（`tags`は jsonb の式。`type`は取込の条件が見る）。"""
    return f"({tags}->>'{ROUTE_TAG}' IN ({sql_literals((BICYCLE, MTB))}) AND {tags}->>'state' IS DISTINCT FROM 'proposed')"


def is_route_part(tags: Mapping[str, str]) -> bool:
    """タグ`tags`の関係が、ルートの一部になりうるか。"""
    return ROUTE_TAG not in tags and PROPOSED_ROUTE_TAG not in tags and tags.get("type", ROUTE_TYPES[0]) in ROUTE_TYPES


def route_part_sql(tags: str) -> str:
    """`is_route_part`の SQL（`tags`は jsonb の式）。"""
    return (f"(NOT {tags} ?| ARRAY[{sql_literals((ROUTE_TAG, PROPOSED_ROUTE_TAG))}]"
            f" AND coalesce({tags}->>'type' IN ({sql_literals(ROUTE_TYPES)}), true))")
