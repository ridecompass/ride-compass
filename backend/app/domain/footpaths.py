"""地図の歩行者用の道の層（道路網に入れていない、歩いて通る道）に載せる道と、道の種類・描き方の宣言。

道は取込済みの道の生データから引き、ルートと所要時間には使わない。道の種類はタイルに焼き、地図は種類ごとの線の形で描き分ける。
"""

from enum import StrEnum
from typing import Any, NamedTuple

from app.domain.map_display import FOOTPATH_LAYER_ID, MAP_LAYERS
from app.domain.material_sql import HIGHWAY_SQL, IS_BRIDGE_SQL, IS_TUNNEL_SQL, sql_literals
from app.domain.road_avoidance import AvoidanceLevel

#: 層に載せる道（OSM の`highway`の値）。道路網の道（表`road_ways`）に入った道は載せない（地図の道の線が描く）。敷地の中の道・
#: 駐車場の通路（`service`）は載せない。この組は地図に歩く道として描くかを決め、走らずに押して歩くかを決める区分
#: （`domain/road_classes.py: RoadClassDefinitions.walking_classes`）からは導かない: 押して歩く区分は道路網の道にだけ当て、
#: 条件は道のタグのほかに派生の段の表の値も読めるので、道路網に無い道には当てられない。
FOOTPATH_HIGHWAYS: tuple[str, ...] = ("footway", "path", "pedestrian", "steps")
_STEPS_HIGHWAY = "steps"
#: タイルの地物が道の種類を持つプロパティ。
FOOTPATH_KIND_PROPERTY = "kind"


class FootpathKind(StrEnum):
    STEPS = "steps"
    BRIDGE = "bridge"
    TUNNEL = "tunnel"
    PATH = "path"


class FootpathKindSpec(NamedTuple):
    label: str
    description: str
    #: 線の太さ（px）。
    width_px: float
    #: 破線の線と隙間の長さ（線の太さに掛ける倍率。地図のライブラリの`line-dasharray`）。Noneなら実線。
    dash: tuple[float, float] | None
    opacity: float


#: 道の種類（並びは凡例の並び）。階段は橋・地下にあっても階段にする（押して上り下りする所を先に見せる）。地下道は地図の上の道と
#: 重なって見えるので、薄く描く。
FOOTPATH_KINDS: dict[FootpathKind, FootpathKindSpec] = {
    FootpathKind.BRIDGE: FootpathKindSpec("歩道橋", "歩行者用の橋です。", width_px=3.5, dash=None, opacity=1.0),
    FootpathKind.TUNNEL: FootpathKindSpec("地下道", "歩行者用の地下道・トンネルです。", width_px=2.5, dash=(0.5, 1.5),
                                          opacity=0.6),
    FootpathKind.STEPS: FootpathKindSpec("階段", "階段です。", width_px=5.0, dash=(0.3, 0.4), opacity=1.0),
    FootpathKind.PATH: FootpathKindSpec("歩道・遊歩道", "歩行者用の道・通りです。", width_px=2.0, dash=(2.0, 1.5), opacity=1.0),
}

#: 道の種類を決める SQL 式（別名`w`の道の生データの行に置く）。
FOOTPATH_KIND_SQL = f"""CASE WHEN {HIGHWAY_SQL} = '{_STEPS_HIGHWAY}' THEN '{FootpathKind.STEPS}'
                             WHEN {IS_BRIDGE_SQL} THEN '{FootpathKind.BRIDGE}'
                             WHEN {IS_TUNNEL_SQL} THEN '{FootpathKind.TUNNEL}'
                             ELSE '{FootpathKind.PATH}' END"""
#: 層に載せる道の条件の SQL 式（別名`w`の道の生データの行に置く）。道路網の道かは読む側が見る。
FOOTPATH_WAY_SQL = f"{HIGHWAY_SQL} IN ({sql_literals(FOOTPATH_HIGHWAYS)})"

assert _STEPS_HIGHWAY in FOOTPATH_HIGHWAYS


#: 歩行者用の道の、道路タブの段で言う扱い。
FOOTPATH_AVOIDANCE_LEVEL: AvoidanceLevel = "exclude"


def footpath_display() -> dict[str, Any]:
    """生成物（`mapDisplay.footpath`）に載せる描き方。`layerId`は地図の層、`roadLayer`は読む道の線のタイルの名前、`color`は色の名前
    （`domain/display_palette.py: SEMANTIC_COLORS`）、`avoidanceLevel`は道路タブの段で言うこの道の扱い（道路網に入れていないので、
    ルートはいつも通らない）。"""
    return {
        "layerId": FOOTPATH_LAYER_ID,
        "roadLayer": dict(MAP_LAYERS)[FOOTPATH_LAYER_ID].data_source,
        "kindProperty": FOOTPATH_KIND_PROPERTY,
        "color": "footpath",
        "avoidanceLevel": FOOTPATH_AVOIDANCE_LEVEL,
        "kinds": {
            kind.value: {"label": spec.label, "description": spec.description, "widthPx": spec.width_px,
                         "dash": None if spec.dash is None else list(spec.dash), "opacity": spec.opacity}
            for kind, spec in FOOTPATH_KINDS.items()
        },
    }
