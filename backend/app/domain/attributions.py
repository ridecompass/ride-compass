"""地図とデータの書き出しに出す出典の文（HTML）と、Overture の地点の出どころの表。"""

from collections.abc import Iterable
from typing import NamedTuple

from app.domain.place_search import ADDRESS_AREA_ATTRIBUTIONS

#: 派生データベースの値を作った元の出典（HTML）。地図の出典表記と、書き出しの README の両方がここから組む。
ELEVATION_ATTRIBUTION = (
    '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noreferrer">'
    '地理院タイル(標高タイル)</a>・<a href="https://maps.gsi.go.jp/development/vt_expt.html" target="_blank" rel="noreferrer">'
    "国土地理院ベクトルタイル提供実験(道路中心線)</a>を加工して作成"
)
ACCIDENT_ATTRIBUTION = (
    '<a href="https://www.npa.go.jp/publications/statistics/koutsuu/opendata/index_opendata.html" target="_blank" '
    'rel="noreferrer">交通事故統計情報</a>（警察庁）を加工して作成'
)
#: CC BY 4.0 はライセンスへのリンクと、変えた旨を求める（3(a)(1)(B)(C)）。
LANDCOVER_ATTRIBUTION = (
    '土地被覆: <a href="https://livingatlas.arcgis.com/landcover/" target="_blank" rel="noreferrer">'
    "Esri, Impact Observatory, Microsoft</a>"
    ' (<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a>)を加工して作成'
)
#: JARTIC のオープンデータの利用規約の、加工した旨の記載例の形。
TRAFFIC_REGULATION_ATTRIBUTION = (
    '交通規制: 公益財団法人日本道路交通情報センター「<a href="https://www.jartic.or.jp/service/opendata/" '
    'target="_blank" rel="noreferrer">交通規制情報</a>」を加工して作成'
)


class OverturePlaceSource(NamedTuple):
    """Overture の地点の出どころ1つの表示。文言は公式の出典の文書（https://docs.overturemaps.org/attribution/ ）の places の節に従う。"""

    #: 「Data from …」に続く名前。
    label: str
    #: ライセンスへのリンク（HTML）。
    license: str
    #: ライセンスの前と後に添える文（Foursquare の著作権の1行・変えた旨・NOTICE）。
    before_license: str = ""
    after_license: str = ""


_CDLA_PERMISSIVE = '<a href="https://cdla.dev/permissive-2-0/" target="_blank" rel="noreferrer">CDLA Permissive 2.0</a>'
_CC0 = '<a href="https://creativecommons.org/publicdomain/zero/1.0/" target="_blank" rel="noreferrer">CC0 1.0</a>'

#: Overture の地点の出どころ（配布の`sources[].dataset`の綴り）→ 表示。出典はこの表の全部から組む。表に無い出どころは
#: 表示の文言とライセンスが決まらないので、その地点を配れない。版が新しい出どころを持ってきたら、出典の文書の文言で行を足す。
OVERTURE_PLACE_SOURCES: dict[str, OverturePlaceSource] = {
    "meta": OverturePlaceSource("Meta", _CDLA_PERMISSIVE),
    "Microsoft": OverturePlaceSource("Microsoft", _CDLA_PERMISSIVE),
    "PinMeTo": OverturePlaceSource("PinMeTo", _CDLA_PERMISSIVE),
    "Krick": OverturePlaceSource("Krick", _CDLA_PERMISSIVE),
    "RenderSEO": OverturePlaceSource("RenderSEO", _CDLA_PERMISSIVE),
    "DAC": OverturePlaceSource("DAC", _CDLA_PERMISSIVE),
    "BrightQuery": OverturePlaceSource("BrightQuery", _CDLA_PERMISSIVE),
    "Birdeye": OverturePlaceSource("Birdeye", _CDLA_PERMISSIVE),
    "Uberall": OverturePlaceSource("Uberall", _CDLA_PERMISSIVE),
    "OpenTravel": OverturePlaceSource("OpenTravel Alliance", _CDLA_PERMISSIVE),
    # Apache 2.0 は、ライセンスの写し・変えた旨・NOTICE の全文を渡すことを求める。
    "Foursquare": OverturePlaceSource(
        "Foursquare", '<a href="{apache_license}" target="_blank" rel="noreferrer">Apache 2.0</a>',
        before_license="Copyright 2024 Foursquare Labs, Inc. All rights reserved. Available under ",
        after_license=". Foursquare data was transformed to the Overture schema. Changed: 2026-03-18. "
                      '<a href="{foursquare_notice}" target="_blank" rel="noreferrer">NOTICE</a>'),
    "AllThePlaces": OverturePlaceSource("AllThePlaces", _CC0),
}


def overture_places_attribution(sources: Iterable[OverturePlaceSource]) -> str:
    """Overture の地点の出典（HTML）。ライセンスと添える文が同じ出どころを、最初に現れた順に1つの括弧へまとめる。"""
    groups: dict[tuple[str, str, str], list[str]] = {}
    for source in sources:
        groups.setdefault((source.before_license, source.license, source.after_license), []).append(source.label)
    credits = ", ".join(f"{', '.join(labels)} ({before}{license}{after})"
                        for (before, license, after), labels in groups.items())
    return ('地点: <a href="https://overturemaps.org/" target="_blank" rel="noreferrer">Overture Maps Foundation</a>'
            f"の名前のある地点を、種類で分け近くの同じ店をまとめて加工。Data from {credits}")


#: 派生データベース（道ごとの値の書き出し）の値を作った元のうち、OSM 以外のもの。OSM の表示は ODbL の文と一緒に README が持つ。
#: 材料の元を足したら、ここにも足す。
DERIVED_DATABASE_ATTRIBUTIONS: tuple[str, ...] = (
    ELEVATION_ATTRIBUTION,
    ACCIDENT_ATTRIBUTION,
    LANDCOVER_ATTRIBUTION,
)

#: 地図へ常に出す出典（HTML）。路面の色・評価・ルートの計算・常設の表示（ヘッダーの天気・警戒度バッジ）へ常に使う
#: データで、どのレイヤーを表示しているかと関係なく出典が要る（レイヤーのソースに付けると、そのレイヤーを消したとき
#: 出典も消える）。公共データ利用規約（PDL1.0）とCC BY 4.0は出典とは別に加工した旨を求め、標高からは勾配を、事故の点から
#: は区間ごとの件数を、アメダスと推計気象分布からは天気を、区域の境界は簡略化して、配信タイルは欠けたズームを隣の
#: ズームから補い降水の色を塗り替え災害の注意の段を薄くして、MSMの格子は地点・時刻へ補間して使っている。気象レイヤーの出典もここが持つ（気象庁のデータは常設の表示
#: で常に使うため）。住所の区画は地点の検索で常に使う。地点（立ち寄り先と地点の検索の施設）は出典を1か所にまとめるためここに置く。基礎地図は配信元のTileJSONが出典を持つので
#: 入れない（入れると2回並ぶ）。データ源を足したら、利用条件（docs/architecture/data-sources.md）と合わせてここも見る。
#: 自分の口・静的ファイルへのリンクは`{名前}`の差し込み口で書く。パスはそれを配る口・ファイルが持ち、生成物を組むときに埋める。
ALWAYS_SHOWN_ATTRIBUTIONS: tuple[str, ...] = (
    '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">'
    "OpenStreetMap contributors</a>",
    # OSM の派生データベースは公に使う間、受け取った人へ渡せるようにする（ODbL 4.6）。
    '道ごとの値の<a href="{derived_database}" target="_blank" rel="noreferrer">派生データベース(ZIP)</a>'
    '(<a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noreferrer">ODbL 1.0</a>)',
    ELEVATION_ATTRIBUTION,
    ACCIDENT_ATTRIBUTION,
    '<a href="https://www.jma.go.jp/" target="_blank" rel="noreferrer">気象庁ホームページ</a>'
    "(アメダス・警報・キキクル・ナウキャスト等)と気象庁"
    '「<a href="https://www.data.jma.go.jp/developer/gis.html" target="_blank" rel="noreferrer">'
    "予報区等GISデータ</a>」を加工して作成",
    "気象庁メソ数値予報モデル(MSM)を加工して作成。"
    '配布: <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Weather data by Open-Meteo.com</a>'
    ' (<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a>)',
    '暑さ指数: 出典 <a href="https://www.wbgt.env.go.jp/" target="_blank" rel="noreferrer">環境省熱中症予防情報サイト</a>',
    LANDCOVER_ATTRIBUTION,
    *ADDRESS_AREA_ATTRIBUTIONS,
    overture_places_attribution(OVERTURE_PLACE_SOURCES.values()),
    # ジャパンサーチのサイトポリシーの出典の記載例（編集・加工して使う場合）の形。
    '寺社: ジャパンサーチ「<a href="https://jpsearch.go.jp/database/bunka" target="_blank" rel="noreferrer">'
    "文化遺産オンライン（文化庁・国立情報学研究所）</a>」のメタデータを、所有者で寺社ごとにまとめて改変して利用",
)
