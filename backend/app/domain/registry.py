"""一次属性の宣言の型。

一次属性の語彙そのものは`domain/primary_attributes.py: PRIMARY_ATTRIBUTES`が宣言する
（ビルド時生成物`primaryAttributes.ts`の元）。
"""

from typing import Literal, get_args

from pydantic import Field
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

#: 一次属性の軸・地図の線の層の色の作り方（`DisplayAxisSpec.palette`）。
DisplayPalette = Literal["ordered", "nominal"]
DISPLAY_PALETTES: tuple[DisplayPalette, ...] = get_args(DisplayPalette)
#: 順序を持たない列挙の色相の起点の枠の数（色相環を等分する）。
NOMINAL_HUE_SLOTS = 12


class DisplayCategorySpec(StrictModel):
    """地図と凡例に出す1行。**束ね方・行の名前・並び順をここが決める。色は決めない。**

    `values`は、この行に属するタイルの値（真偽値の属性ならtrue）。利用者から見て区別する
    意味の無い値は1行へまとめる（車道用と歩道用の踏切など）——網羅ではなく
    「走りやすさの違いが出る単位」で束ねる。

    色は軸の`palette`・`hue_slot`・`tone`と行数から導く（レンズの段の色を境界の個数から補間するのと同じ形）。
    **行ごとに色を持たせない**——持たせると、行が1つ増えたときに色を手で決め直すことになり、
    パレットの意味（中立か評価か）もその場の判断で破れる。
    """

    key: str
    label: str = Field(min_length=1)
    values: tuple[str | bool, ...]
    #: 凡例の行の（i）から開く、この行に何が入るかの説明。利用者の言葉で書き、OSMのタグは括弧で添える程度にする。
    description: str = Field(min_length=1)
    #: 地図の点を描く絵の名前。絵の描き方は画面が持つ。色だけでは、同時に出る点のレイヤーどうしを見分けられないので、形でも分ける。
    #: 点の先頭の軸の行の全部に、行ごとに違う絵を付ける（絵の無い行は描けず、一部の行だけ形が違うと形が分類の意味を持ってしまう）。
    glyph: str | None = None
    #: この行の点の大きさ（`None`は既定の大きさ）。付けた軸が点の大きさを決める軸になる。
    #: 付けるのは点の軸のうち1本だけ（2本に付けると、1つの点の大きさがどちらの軸の行で決まるかが無くなる）。
    radius_px: int | None = None


class DisplayAxisSpec(StrictModel):
    """地図の1レイヤーが持つ絞り込みの軸。行の並びと、行を判定するタイルのプロパティ。

    ほとんどの属性は軸を1本しか持たない（プロパティ＝属性そのもの）。事故のように1つの点へ
    複数の見方があるときだけ2本以上になり、**すべてANDで効く**。**色は先頭の軸だけが持つ**
    ——2本目以降に色を持たせると、地図に塗られない色が凡例にだけ並ぶ。
    """

    key: str
    #: 軸が1本だけなら見出しは要らない（レイヤー名で足りる）。
    label: str = ""
    #: 行の判定に使うタイルのプロパティ名。
    property: str
    #: 色の作り方。`ordered`＝順序のある分類（幹線→細街路）を単一色相の濃淡で、
    #: `nominal`＝順序を持たない列挙を中立の色相で分ける。**評価配色（緑〜赤）は
    #: 使わない**——観測された事実の分類へ良し悪しの順序を持ち込むと、地図の上で
    #: 事実と評価が混ざる。先頭以外の軸は持たない（`None`）。
    palette: DisplayPalette | None = None
    #: 順序を持たない列挙の、色相の起点（色相環を12に分けた枠の番号）。軸の行はここから
    #: 色相環を等分して配る。**軸をまたいで重複させない**——同じ起点だと、1行しか持たない
    #: 軸どうし（トンネルと一方通行）が必ず同じ色になる。
    hue_slot: int | None = Field(default=None, ge=0, lt=NOMINAL_HUE_SLOTS)
    #: 順序を持たない列挙の明度と彩度の段（`None`は標準）。**同時に出る点のレイヤーどうしは段を変える**
    #: ——色相の起点を変えても、行を色相環へ等分して配る以上、レイヤーをまたいで近い色相が残る。
    tone: Literal["dark", "light", "vivid"] | None = None
    categories: tuple[DisplayCategorySpec, ...]


class PrimaryAttributeSpec(StrictModel):
    """一次属性の宣言。`label`はユーザー向け正式名称の単一ソース。

    `geometry`は値が載る図形で、レイヤーの描き方（線・点・面）を決める。`display_axes`は地図に出す束ね方・
    行の名前・色。空なら地図に線・点としては出さない（幾何を持つことと、地図へ出すことは別）。
    """

    attr_id: str
    #: 空を許すと、地図チップ・サイドバーが名前を引けない属性を登録できてしまう。
    label: str = Field(min_length=1)
    geometry: _PrimaryAttributeGeometry
    display_axes: tuple[DisplayAxisSpec, ...] = ()
    #: 値が載るタイルの系統（`TileKind`の名前）。地図へ出す
    #: 属性だけが持つ。**どのソースから読むかを画面が決めない**——決めさせると、系統を
    #: 1つ足したときに画面側の対応表も直すことになる。
    tile_kind: TileKind | None = None
    #: 地図の点の不透明度。既定（`map_display.py: POINT_OPACITY`）と違う濃さで描く点の属性だけが持つ。
    point_opacity: float | None = Field(default=None, gt=0, le=1)
    #: 点の名前（店名等）を持つタイルのプロパティ。名前のある点を押すと、名前と、名前と位置で外の地図を開く導線を出す。
    point_name_property: str | None = None
    #: 地図に点を描き始める縮尺。これより引いた縮尺では描かない。道に沿って密に並び、引いた縮尺で描くと地図が点で埋まる属性だけが持つ。
    point_min_zoom: int | None = Field(default=None, ge=0)
    #: 地図で点の印が重なったとき、どの属性の印を残すか。大きい属性の印を残し、同じなら宣言の後の属性の印を残す。
    point_priority: int = 0
    #: 地図で同じ属性の印が重なったとき、どの印を残すかを先に決める軸（`DisplayAxisSpec.key`）。前の軸ほど強く、軸の中は行の
    #: 宣言の順に残す。軸で決まらない印は、束ねた点の数の多い印を残す。
    point_priority_axes: tuple[str, ...] = ()
