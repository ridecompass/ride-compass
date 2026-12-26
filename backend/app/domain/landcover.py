"""土地被覆クラス別割合（`edge_landcover.lc_*`）の算出。

Esri×Impact Observatory Sentinel-2 10m Annual LULCの画素値ヒストグラム（バッチが
道路centerline周囲のリングから集計したクラス別画素数）を、クラスごとの割合(%)へ
変換するだけの純関数群。どのクラスが「遮蔽」でどのクラスが「開放」かという判断は
一切行わない——その判断は、割合を読む側（地図の面の塗り・ルートの区間の「公園・水辺」）が持つ。材料段階で分類を固定すると、
読む側を見ただけでは何がどの分類に数えられているか分からなくなるため。
"""

from dataclasses import dataclass, field, fields, replace
from typing import Annotated, Any

from pydantic import Field, create_model

from app.domain.strict_model import StrictModel

@dataclass(frozen=True)
class LandcoverClass:
    """土地被覆1クラスの表示上の定義。

    `LandcoverPercentages`の割合列・表示名・色を1組で持つ（配布の画素値との対応は取り込む側の
    `infrastructure/source_models.py: LULC_CLASS_PIXELS`が持つ）。地図タイルの
    塗り（`infrastructure/landcover_raster.py`）も、凡例と道の窓の表示名
    （frontendへは`scripts/export_openapi.py`が`landcover-classes.json`として書き出す）も、
    このレジストリだけを見る。
    """

    #: `LandcoverPercentages`の対応する割合列の名前。宣言（`LANDCOVER_CLASSES`）の欄の名前から入る。
    percent_field: str = field(default="", kw_only=True)
    label: str
    #: 地図へ塗る色。配信元の公式配色をそのまま使わない——建物が鮮やかな赤で、この
    #: アプリでは赤が「負荷が大きい」を表す色として既に使われているため、市街地が
    #: 常時その色で覆われると他の赤の意味が薄れる。色相は自然な連想（水=青・樹木=緑）を
    #: 保ちつつ、下の道路・地名が読める彩度に落とす。
    color: str
    #: 地図の凡例の行が開く説明。配信元のクラスの定義を利用者の言葉にしたもの。塗りに効かないので、タイルの世代を
    #: 導く署名（このクラスの`repr`）に入れない。
    description: str = field(repr=False)
    #: 地図の面レイヤーで塗るか。Falseでも道の窓の割合には出る（数値は他の
    #: クラスに薄められない）。塗らないのは、**そのクラスが広い範囲を単色で覆ってしまい、
    #: 基礎地図を隠すわりに何も足さない**場合に限る。
    painted: bool = True
    #: 区間の小窓で言わないか。言わなくても利用者が前提にしているクラスで、出しても区間の様子を何も伝えない。塗りに効かないので、
    #: タイルの世代を導く署名に入れない。
    assumed: bool = field(default=False, repr=False)


#: 割合列の名前の、クラスの鍵（`landcover_key`）の後ろ。
_PERCENT_SUFFIX = "_percent"


@dataclass(frozen=True)
class PerLandcoverClass[T]:
    """土地被覆のクラスごとに1つずつの値。欄はどれも必須なので、クラスを足すと書き漏らした表を、綴りの誤りと同じく型の検査が
    落とす。欄の順が表示順で、割合の大きくなりやすいクラスから並べ、同率のときの並びもこれで決まる。"""

    built: T
    trees: T
    crops: T
    rangeland: T
    water: T
    flooded_veg: T
    bare: T
    snow_ice: T

    def items(self) -> list[tuple[str, T]]:
        """（割合列の名前, 値）を欄の順に。"""
        return [(f.name + _PERCENT_SUFFIX, getattr(self, f.name)) for f in fields(self)]


#: どのクラスでもない画素（No Data・Clouds）は表示対象を持たないため含まない。
_CLASSES = PerLandcoverClass(
    # 建物は塗らない。既定の現在地（都心）では画素の85〜95%がこのクラスで、塗ると画面
    # 全体が単色で覆われ基礎地図が濁るだけになる（関東本土全体では中央値3%で、都心だけが
    # 極端に偏る）。建物があることは基礎地図から分かる。塗らなくても色は配り、他のクラスの色と並べたときに
    # 「地」として読ませるため無彩色にする。
    built=LandcoverClass(
        "建物", "#9AA0A6",
        "建物・大きな道路や線路・駐車場など、人が作った固い地面。",
        painted=False,
        assumed=True,
    ),
    trees=LandcoverClass(
        "樹木", "#4C8C4A",
        "森林・林など、背の高い木がまとまって茂る所。",
    ),
    crops=LandcoverClass(
        "農地", "#E0C066",
        "人が植えた作物の畑。木の高さになるものは含まず、休耕地は含む。",
    ),
    rangeland=LandcoverClass(
        "草地", "#C3B78F",
        "高い木がほとんど無く、草に覆われた開けた所。",
    ),
    water=LandcoverClass(
        "水面", "#4A7FB5",
        "川・湖・海など、一年の大半に水がある所。",
    ),
    flooded_veg=LandcoverClass(
        "湿地", "#7FB99B",
        "冠水した草地など、一年の大半に植物と水が混じっている所。",
    ),
    bare=LandcoverClass(
        "裸地", "#C4B4A3",
        "河川敷・造成地など、一年を通して植物がほとんど無い岩や土・砂の所。",
    ),
    snow_ice=LandcoverClass(
        "雪氷", "#D8E6F0",
        "一年中、雪か氷に覆われた所。",
    ),
)
#: 表示順（`PerLandcoverClass`の欄の順）。
LANDCOVER_CLASSES: tuple[LandcoverClass, ...] = tuple(
    replace(cls, percent_field=name) for name, cls in _CLASSES.items())


#: 割合列の名前（名前の順）。
PERCENT_FIELDS: tuple[str, ...] = tuple(sorted(cls.percent_field for cls in LANDCOVER_CLASSES))


def landcover_key(percent_field: str) -> str:
    """割合列の名前（`crops_percent`）から、材料の列（`lc_crops`）・集計SQLの別名が使うクラスの鍵（`crops`）。"""
    return percent_field.removesuffix(_PERCENT_SUFFIX)


#: 材料の割合列（`lc_*`）と1対1のモデル。**クラスの宣言から作る**
#: ——手で並べると、宣言したクラスに対応する項目が無いまま集計だけが走り、その列の
#: 割合がどこへも入らない（SQLは列を吐き、読む側はその名前を知らない）。
_PERCENT_FIELDS: dict[str, Any] = {name: (float, ...) for name in PERCENT_FIELDS}

LandcoverPercentages = create_model(
    "LandcoverPercentages",
    __base__=StrictModel,
    **_PERCENT_FIELDS,
)


# 地図タイルとして配信するズーム範囲。
#
# 上限は元データの分解能（10m画素がz14でほぼ1画素1画素に対応する）で、それ以上は
# MapLibreが拡大して見せる。下限は読み取りコストではなく見え方で決めている——配布元の
# GeoTIFFは縮小画像を同梱しており、広い範囲を覆うタイルも間引いて読めば安く作れる
# （東京付近の1タイルでz6=97ms・z10=30ms・z14=14ms、開発機実測）。ラスタが覆うのは
# UTMゾーン1枚ぶんで、これより広い表示では面が画面の一部を塗るだけになり読み取れない。
LANDCOVER_TILE_MIN_ZOOM = 6
LANDCOVER_TILE_MAX_ZOOM = 14
#: 配信するタイルの一辺の画素数。取込（`tile_classes`の配列）もこの幅で読む。
LANDCOVER_TILE_SIZE_PX = 256
LandcoverTileZoom = Annotated[int, Field(ge=LANDCOVER_TILE_MIN_ZOOM, le=LANDCOVER_TILE_MAX_ZOOM)]

