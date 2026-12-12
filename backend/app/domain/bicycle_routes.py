"""OSM の自転車ルートの関係の読み方の決まり。取込の条件（どの関係を採るか・どの子をたどるか）、`source_profile.yaml`の確かめ、
派生の SQL（道がどのルートに入るか）が、ここの値と判断から作る。

- ルート: `route`か`proposed:route`が自転車・MTB の関係。
- ルートの一部: `route`も`proposed:route`も無く、`type`がルートの形（`route`・`superroute`）か無い子。一番近いルートの祖先に属する。
  それ以外の子（`type=multipolygon`・`site`等や、ほかの乗り物のルート）はたどらない。
- 道の「自分のルート」: 道を直に持つか、一部を通して持つルート（いくつもありうる）。「束ねる親」: 自分のルートを子に持つルート
  （superroute の鎖。何段でも、輪は止める。https://wiki.openstreetmap.org/wiki/Relation:superroute ）。
- 今あるか計画中か: 自分のルートからその道までの道筋ごとに決め、道筋の上（自分のルートを含む）に`state=proposed`か
  `proposed:route`が1つでもあれば計画中（https://wiki.openstreetmap.org/wiki/Key:state ）。
"""

from collections.abc import Mapping
from typing import Any

from app.domain.material_sql import sql_literals

#: 関係の乗り物のタグ。
ROUTE_TAG = "route"
#: 計画中のルートの乗り物を、接頭辞で書くタグ。
PROPOSED_ROUTE_TAG = "proposed:route"
#: ルートの運用の状態のタグと、計画中の値。
STATE_TAG = "state"
PROPOSED_STATE = "proposed"
#: 今ある自転車ルートと MTB のルートの乗り物の値。材料はこの2つを分けて持つ。
BICYCLE = "bicycle"
MTB = "mtb"
VEHICLES = (BICYCLE, MTB)
#: ルートの形の`type`。取込はこの形のルートを採り、ルートの一部の子もこの形（か`type`の無いもの）に限る。
ROUTE_TYPES = ("route", "superroute")
#: 取込が採る関係の条件（`source_profile.yaml`の`rows.any_of`の形）。
ROUTE_RELATION_RULES: list[dict[str, Any]] = [
    {"type": list(ROUTE_TYPES), ROUTE_TAG: list(VEHICLES)},
    {"type": list(ROUTE_TYPES), PROPOSED_ROUTE_TAG: list(VEHICLES)},
]


def is_route_part(tags: Mapping[str, str]) -> bool:
    """タグ`tags`の入れ子の子が、ルートの一部か。"""
    return ROUTE_TAG not in tags and PROPOSED_ROUTE_TAG not in tags and tags.get("type", ROUTE_TYPES[0]) in ROUTE_TYPES


def route_part_sql(tags: str) -> str:
    """`is_route_part`の SQL（`tags`は jsonb の式）。"""
    return (f"(NOT {tags} ?| ARRAY[{sql_literals((ROUTE_TAG, PROPOSED_ROUTE_TAG))}]"
            f" AND coalesce({tags}->>'type' IN ({sql_literals(ROUTE_TYPES)}), true))")
