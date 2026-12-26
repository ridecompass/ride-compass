"""一次属性の宣言の型。

一次属性の語彙そのものは`domain/primary_attributes.py: PRIMARY_ATTRIBUTES`が宣言する
（ビルド時生成物`primaryAttributes.ts`の元）。
"""

from typing import Literal, get_args

from pydantic import Field, field_serializer
from app.domain.strict_model import StrictModel


#: 一次属性の値が載る図形。線=道の一部、点=地点、面=空間に広がる値。
#: **地図へ出すかどうかはこれとは別で、画面側が決める**（点である交差点は出していない）。
_PrimaryAttributeGeometry = Literal["line", "point", "area"]

#: DBから焼いて配るタイルの系統。配信のパス・世代の表（`infrastructure/region_tile_cache.py: MVT_TILE_GENERATIONS`）・
#: ディスクの鍵・点のレイヤーの名前（`infrastructure/point_tile_layers.py`）が、この名前でつながる。
#: 道の線のタイル（`domain/map_display.py: RoadTileSource`）と点のタイル（`infrastructure/point_tile_layers.py`）に分かれる。
RoadTileKind = Literal["road_surface", "regulation_reference", "footpath"]
PointTileKind = Literal["poi", "accident", "stop_place"]
TileKind = RoadTileKind | PointTileKind

#: 地図の線の層の色の作り方。
DisplayPalette = Literal["ordered", "nominal"]
DISPLAY_PALETTES: tuple[DisplayPalette, ...] = get_args(DisplayPalette)
#: 順序を持たない列挙の色相の起点の枠の数（色相環を等分する）。
NOMINAL_HUE_SLOTS = 12


class DisplayCategorySpec(StrictModel):
    """地図と凡例に出す1行。**束ね方・行の名前・並び順をここが決める。色は決めない。**

    `values`は、この行に属するタイルの値（真偽値の属性ならtrue）。利用者から見て区別する
    意味の無い値は1行へまとめる（車道用と歩道用の踏切など）——網羅ではなく
    「走りやすさの違いが出る単位」で束ねる。

    色は軸の`hue_slot`・`tone`と行数から導く（レンズの段の色を境界の個数から補間するのと同じ形）。
    **行ごとに色を持たせない**——持たせると、行が1つ増えたときに色を手で決め直すことになり、
    パレットの意味（中立か評価か）もその場の判断で破れる。
    """

    key: str
    label: str = Field(min_length=1)
    values: tuple[str | bool, ...]
    #: 凡例の行の（i）から開く、この行に何が入るかの説明。利用者の言葉で書き、OSMのタグは括弧で添える程度にする。
    description: str = Field(min_length=1)


class GlyphCategorySpec(DisplayCategorySpec):
    """色の軸の1行。"""

    #: 地図の点を描く絵の名前。絵の描き方は画面が持つ。色だけでは、同時に出る点のレイヤーどうしを見分けられないので、形でも分ける。
    #: 行ごとに違う絵を付ける（一部の行だけ形が違うと、形が分類の意味を持ってしまう）。
    glyph: str


class SizedCategorySpec(DisplayCategorySpec):
    """大きさの軸の1行。"""

    #: この行の点の大きさ。行ごとに違う大きさにする。
    radius_px: int


class _DisplayAxisFields(StrictModel):
    key: str
    #: 軸が1本だけなら見出しは要らない（レイヤー名で足りる）。
    label: str = ""
    #: 行の判定に使うタイルのプロパティ名。
    property: str


class ColorAxisSpec(_DisplayAxisFields):
    """点の色と絵を決める軸（属性の先頭の軸）。順序を持たない列挙を中立の色相で分ける。

    **評価配色（緑〜赤）は使わない**——観測された事実の分類へ良し悪しの順序を持ち込むと、地図の上で事実と評価が混ざる。
    """

    #: 色相の起点（色相環を12に分けた枠の番号）。軸の行はここから色相環を等分して配る。**属性をまたいで重複させない**
    #: ——同じ起点だと、行の少ない軸どうしが同じ色になる。
    hue_slot: int = Field(ge=0, lt=NOMINAL_HUE_SLOTS)
    #: 明度と彩度の段（`None`は標準）。**同時に出る点のレイヤーどうしは段を変える**
    #: ——色相の起点を変えても、行を色相環へ等分して配る以上、レイヤーをまたいで近い色相が残る。
    tone: Literal["dark", "light", "vivid"] | None = None
    categories: tuple[GlyphCategorySpec, ...]


class SizeAxisSpec(_DisplayAxisFields):
    """点の大きさを決める軸（属性の2本目の軸）。色と絵を持たない——持たせても、地図は先頭の軸の色と絵で描く。"""

    categories: tuple[SizedCategorySpec, ...]


class PlainAttributeSpec(StrictModel):
    """地図へ点として描かない一次属性の宣言。`label`はユーザー向け正式名称の単一ソース。

    点の描き方の欄は、点の属性（`PointAttributeSpec`）と同じ形で配るために、既定の値だけを持てる。
    """

    attr_id: str
    #: 空を許すと、地図チップ・サイドバーが名前を引けない属性を登録できてしまう。
    label: str = Field(min_length=1)
    geometry: _PrimaryAttributeGeometry
    display_axes: tuple[()] = ()
    tile_kind: None = None
    point_opacity: None = None
    point_name_property: None = None
    point_min_zoom: None = None
    point_priority: Literal[0] = 0
    point_priority_axes: tuple[()] = ()


class PointAttributeSpec(StrictModel):
    """地図へ点として描く一次属性の宣言。

    `display_axes`は地図に出す束ね方・行の名前・色。軸が2本なら**すべてANDで効く**（事故のように1つの点へ複数の見方があるとき）。
    """

    attr_id: str
    label: str = Field(min_length=1)
    geometry: Literal["point"]
    display_axes: tuple[ColorAxisSpec] | tuple[ColorAxisSpec, SizeAxisSpec]
    #: 値が載るタイルの系統（`PointTileKind`の名前）。**どのソースから読むかを画面が決めない**——決めさせると、系統を
    #: 1つ足したときに画面側の対応表も直すことになる。
    tile_kind: PointTileKind
    #: 地図の点の不透明度。既定（`map_display.py: POINT_OPACITY`）と違う濃さで描く点の属性だけが持つ。
    point_opacity: float | None = Field(default=None, gt=0, le=1)
    #: 点の名前（店名等）を持つタイルのプロパティ。名前のある点を押すと、名前と、名前と位置で外の地図を開く導線を出す。
    point_name_property: str | None = None
    #: 地図に点を描き始める縮尺。これより引いた縮尺では描かない。道に沿って密に並び、引いた縮尺で描くと地図が点で埋まる属性だけが持つ。
    point_min_zoom: int | None = Field(default=None, ge=0)
    #: 地図で点の印が重なったとき、どの属性の印を残すか。大きい属性の印を残し、同じなら宣言の後の属性の印を残す。
    point_priority: int = 0
    #: 地図で同じ属性の印が重なったとき、どの印を残すかを先に決める、この属性の軸そのもの（配るときは軸の`key`）。前の軸ほど
    #: 強く、軸の中は行の宣言の順に残す。軸で決まらない印は、束ねた点の数の多い印を残す。
    point_priority_axes: tuple[ColorAxisSpec | SizeAxisSpec, ...] = ()

    @field_serializer("point_priority_axes")
    def _axis_keys(self, axes: tuple[ColorAxisSpec | SizeAxisSpec, ...]) -> tuple[str, ...]:
        return tuple(axis.key for axis in axes)


#: 一次属性の宣言。値が載る図形と、地図へ点として描くかで型が分かれる。
PrimaryAttributeSpec = PlainAttributeSpec | PointAttributeSpec
