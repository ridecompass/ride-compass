"""入場料の要る園（遊園地・動物園・水族館・プールや、料金の要る公園・庭園）の敷地の読み方の決まり。取込の条件（どの面を採るか）と
派生の SQL（どの区間が敷地の中にあるか）が、ここの値と判断から作る。

OSM では、有料・開園時間は敷地の面にだけ書かれ、中の道は`highway=footway`だけのことが多い（門も`barrier=gate`だけ）。道のタグからは
外れないので、敷地の面から中の道を決める。料金の書かれていない公園・庭園は、通り抜けられる道として残す。

面は、閉じた道（way）と、`type=multipolygon`の関係の外周から作る（https://wiki.openstreetmap.org/wiki/Relation:multipolygon ）。
"""

from collections.abc import Mapping

from app.domain.material_sql import normalized_tag_sql, sql_literals
from app.domain.traffic import BICYCLE_ALLOWED_VALUES

#: 入場料が要るものとして、料金のタグを見ずに採る`tourism`の値。
_PAID_TOURISM = frozenset({"theme_park", "zoo", "aquarium"})
#: 料金のタグを見ずに採る`leisure`の値。
_PAID_LEISURE = frozenset({"water_park"})
#: 料金（`fee=yes`）が書かれていれば採る`leisure`の値。
_FEE_LEISURE = frozenset({"park", "garden"})
#: 敷地を面として描く関係の`type`。
_MULTIPOLYGON = "multipolygon"

#: 区間の線のうち敷地の面の内側にある長さの割合が、これを超えると敷地の中の道と数える。縁をなぞる道・門の外から入口に
#: 触れるだけの道を外さず、中を通る道を外す。
INSIDE_SHARE = 0.5


def takes_area(tags: Mapping[str, str], is_relation: bool) -> bool:
    """タグ`tags`の面（関係なら`is_relation`）が入場料の要る園の敷地で、取込が敷地のソースへ採るか。関係は`type=multipolygon`の
    ものだけが面を描く。"""
    paid = (tags.get("tourism") in _PAID_TOURISM or tags.get("leisure") in _PAID_LEISURE
            or (tags.get("leisure") in _FEE_LEISURE and tags.get("fee") == "yes"))
    return paid and (not is_relation or tags.get("type") == _MULTIPOLYGON)


def bicycle_allowed_sql(tags: str) -> str:
    """道（`tags`は jsonb の式）が、自転車で通れると書かれているかの SQL。敷地の中でもこの道は外さない。"""
    return f"coalesce({normalized_tag_sql('bicycle', tags)} IN ({sql_literals(sorted(BICYCLE_ALLOWED_VALUES))}), false)"
