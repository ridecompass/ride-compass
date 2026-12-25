"""動的気象で地図に描くものの宣言。画面（生成物経由）とプリウォーム（本番プロセス）の両方が読む。"""

from collections.abc import Sequence
from typing import Literal, NamedTuple

from app.domain.weather_display import (
    RISK_LEVEL_COLORS,
    THUNDER_ACTIVITY_LEVELS,
    TORNADO_POTENTIAL_LEVELS,
    LevelColor,
    RiskLevel,
)
from app.domain.jma_tile_specs import (
    JMA_ELEMENTS,
    JMA_REFRESH_INTERVAL_SECONDS,
    JmaFrame,
    JmaTileSpec,
    TargetTimesReader,
    effective_max_zoom,
    jma_target_times_paths,
    jma_tile_spec,
    jma_url_template,
)
from app.domain.weather_display import LINEAR_RAINBAND_COLOR, LINEAR_RAINBAND_OUTLINE_COLOR

#: 動的気象の描き方の種類。配信元が描いた画像（`rasterTile`）・配信元の地物（`vectorTile`）・
#: MSMの格子点を中心にした升目の塗り（`gridFill`）・格子点や地点の記号（`gridMark`）・配信元がGeoJSONで配る領域の輪郭線（`outline`）。
WeatherRenderKind = Literal["rasterTile", "vectorTile", "gridFill", "gridMark", "outline"]
_TILE_KINDS: frozenset[str] = frozenset({"rasterTile", "vectorTile"})

#: 選んだ時刻に対してどのコマを描くか。
#: - `nearest`: 範囲内で一番近いコマ。範囲の外の時刻には描かない（古いコマを出し続けない）。
#: - `latestObservation`: 観測だけが届く要素。観測は「今」より遅れて届くので、最新の観測から
#:   `window_minutes`先までは最新の観測を出し、それより先には描かない（先の観測は存在しない）。
#: - `current`: 「現在」の単一値。`window_minutes`が無ければ時刻によらず描き、あれば現在から
#:   その幅の間だけ描く（予報の意味そのものが「今後N時間」のもの）。
FrameRuleKind = Literal["nearest", "latestObservation", "current"]

#: MSMの予報を、現在時刻から何時間先まで読むか。runごとの予報時間（39時間、00/12UTCのrunは78時間）を超える分は
#: 配信元のデータ終端で打ち切られる。生成物`mapDisplay`へも焼くので、環境の設定で上書きできる口を持たない
#: （変えるときは配り直す）。
MSM_FORECAST_HOURS = 48

#: MSMの格子点から描く要素が読む値（`GET /api/weather/msm-grid`の格子点の欄）。
GridValue = Literal["precipitation", "wind"]

#: 配信元が値の段ごとに色を焼き込んで配る要素の、その段の宣言（`domain/weather_display.py`。生成物
#: `weather-scales.json`の同じ名前の鍵）。
LevelScale = Literal["risk_levels", "thunder_activity", "tornado_potential"]

#: 段の名前ごとの段の並び。
LEVELS_OF_SCALE: dict[LevelScale, tuple[LevelColor | RiskLevel, ...]] = {
    "risk_levels": RISK_LEVEL_COLORS,
    "thunder_activity": THUNDER_ACTIVITY_LEVELS,
    "tornado_potential": TORNADO_POTENTIAL_LEVELS,
}


class FrameRule(NamedTuple):
    kind: FrameRuleKind
    window_minutes: int | None = None


_NEAREST = FrameRule("nearest")


def reach_text(minutes: int) -> str:
    """予測が届く先（分）を、地図の説明の文で言う語（「60分」「15時間」）。1時間を超えて時間で割り切れれば時間で言う。"""
    return f"{minutes // 60}時間" if minutes > 60 and minutes % 60 == 0 else f"{minutes}分"


def forecast_reach(*element_ids: str) -> str:
    """配信要素の予測が届く先を言う語（`reach_text`）。配信の宣言の値から作る。並べた要素の届く先がそろわなければ
    落とす（1つの語で言えない）。"""
    minutes = {JMA_ELEMENTS[element_id].forecast_minutes for element_id in element_ids}
    if len(minutes) != 1 or None in minutes:
        raise ValueError(f"予測が届く先がそろっていない: {element_ids} {minutes}")
    (value,) = minutes
    assert value is not None
    return reach_text(value)


class WeatherElement(NamedTuple):
    """動的気象で地図に描くもの1つ。**ここへ1件足すと要素が1つ増える**（画面は描き方だけを持つ）。"""

    #: チップid。1つのチップが複数の要素をまとめて出す。
    group: str
    #: チップの中の名前付きソース。同じ名前を描き方違いで複数の要素が名乗ってよい
    #: （届いた中身の種類がどちらを出すかを決める）。
    source: str
    kind: WeatherRenderKind
    #: 気象庁の配信要素id（配信元のパス`.../surf/<id>/`）を、**時刻の段の順**（近い時刻から）に並べる
    #: ——1つの名前付きソースが、選んだ時刻によって別の配信要素から届くことがある。タイルで描くものは
    #: 全段が`JMA_ELEMENTS`にタイルの仕様を持ち、ソースのズーム範囲は1つなので段の間で一致する。
    #: MSMの格子点から描くものは空。
    jma_elements: tuple[str, ...]
    #: 画面で要素を呼ぶ名前（▶パネルで要素ごとに表示を切り替える行の名前）。同じ名前付き
    #: ソースの要素は同じ名前を持つ。
    label: str
    #: 選んだ時刻に対して描くコマの規則。同じ名前付きソースの要素は同じ規則を持つ
    #: （1つのソースの時刻の段は1本の時系列につながる）。
    frame_rule: FrameRule
    #: MSMの格子点から描く要素が読む値。配信元から取る要素はNone。
    grid_value: GridValue | None = None
    #: 地図がこの要素を塗る段。災害のチップは、同じ段で塗る要素の名前を見出しにして段を凡例に並べる。
    #: 段を持たない要素（記号・輪郭線・升目の塗り）と、凡例を別に持つ降水の要素はNone。
    level_scale: LevelScale | None = None
    #: 要素を利用者に言う文。災害のチップは▶パネルの要素の行の（i）から開き、凡例の色を持つ要素は凡例の行に出す。
    #: 同じ名前付きソースの要素は同じ説明を持つ。
    description: str | None = None
    #: 説明を凡例の行に出す要素の、行の色（配信元が地図に塗る色そのもの）。説明を持つ要素だけが持てる。
    #: 同じ名前付きソースの要素は同じ色を持つ。
    legend_color: str | None = None
    #: チップを出したとき、この要素を隠した状態で始めるか（▶パネルの要素の行から出せる）。ほかの要素と同じ範囲に
    #: 同じ段を重ねる要素に付ける。同じ名前付きソースの要素は同じ値を持つ。
    initially_hidden: bool = False


#: 線状降水帯予測を重ねる幅（分）。「今後3時間以内に大雨のおそれ」という予報なので、現在から3時間先の間だけ重ねる。
_LINEAR_RAINBAND_WINDOW_MINUTES = 3 * 60

#: 大雨キキクルの説明が名前で引く、統合する元の要素の名前。
_INUNDATION_LABEL = "浸水キキクル"
_FLOOD_LABEL = "洪水キキクル（河川）"

#: 並びが同じ段（面・線・記号）の中の重なり順になる。災害は面を下に、見落としやすい線（洪水）・
#: 点（落雷）を上に置き、大雨は土砂・浸水を統合した指標なので個別の2つより下に置く。
WEATHER_ELEMENTS: tuple[WeatherElement, ...] = (
    # 降水。60分先までは降水ナウキャスト、その先15時間先までは降水短時間予報を配信元のラスタで描き、
    # その先はMSMの格子点の値で升目を塗る。どれが届くかは選んだ時刻で決まる。
    WeatherElement("precipitationNowcast", "main", "rasterTile", ("hrpns", "rasrf"), "降水", _NEAREST),
    WeatherElement("precipitationNowcast", "main", "gridFill", (), "降水", _NEAREST, grid_value="precipitation"),
    # 矩形に見えることも説明に書く（細かい雨域と重なると描画の不具合に見える）。
    WeatherElement(
        "precipitationNowcast",
        "linearRainband",
        "rasterTile",
        ("sjfcstmap",),
        "線状降水帯予測",
        FrameRule("current", _LINEAR_RAINBAND_WINDOW_MINUTES),
        description=(
            f"今後{reach_text(_LINEAR_RAINBAND_WINDOW_MINUTES)}以内に大雨のおそれがある所。"
            f"予測の領域を四角で示し、現在から{reach_text(_LINEAR_RAINBAND_WINDOW_MINUTES)}先までだけ出ます。"
        ),
        legend_color=LINEAR_RAINBAND_COLOR,
    ),
    # 今まさに追跡中の線状降水帯の雨域（実況と予測）。公式の既定の表示と同じく2つを同じ見た目で重ねる。
    # 説明の文言は配信元の公式の画面の凡例に合わせる。
    *(
        WeatherElement(
            "precipitationNowcast",
            source,
            "outline",
            (element_id,),
            "線状降水帯の雨域",
            _NEAREST,
            description=(
                "大雨災害発生の危険度が急激に高まっている線状降水帯の雨域。"
                f"輪郭線で示し、実況から{forecast_reach('slmcs_unifyfcst')}先までだけ出ます。"
            ),
            legend_color=LINEAR_RAINBAND_OUTLINE_COLOR,
        )
        for source, element_id in (
            ("linearRainbandArea", "slmcs_unify"),
            ("linearRainbandAreaForecast", "slmcs_unifyfcst"),
        )
    ),
    WeatherElement("windVector", "arrow", "gridMark", (), "風", _NEAREST, grid_value="wind"),
    # キキクルは「現在の危険度」だけを配るので、選んだ時刻によらず描く。
    WeatherElement(
        "disaster",
        "heavyRain",
        "rasterTile",
        ("rain_mesh",),
        "大雨キキクル",
        FrameRule("current"),
        level_scale="risk_levels",
        description=f"{_INUNDATION_LABEL}と{_FLOOD_LABEL}のうち、危険度の高い方を段階で示す気象庁の情報。",
        # 浸水キキクルと同じ範囲に同じ段を重ねる（https://www.jma.go.jp/jma/kishou/know/bosai/riskmap_heavyrain.html）。
        initially_hidden=True,
    ),
    WeatherElement(
        "disaster",
        "landslide",
        "rasterTile",
        ("land",),
        "土砂災害キキクル",
        FrameRule("current"),
        level_scale="risk_levels",
        description="がけ崩れ・土石流など、大雨による土砂災害の危険度の高まりを段階で示す気象庁の情報。",
    ),
    WeatherElement(
        "disaster",
        "inundation",
        "rasterTile",
        ("inund",),
        _INUNDATION_LABEL,
        FrameRule("current"),
        level_scale="risk_levels",
        description="強い雨で、道路や低い土地が水につかる危険度を示す気象庁の情報。",
    ),
    WeatherElement(
        "disaster",
        "thunder",
        "rasterTile",
        ("thns",),
        "雷ナウキャスト",
        _NEAREST,
        level_scale="thunder_activity",
        description=f"雷の激しさと起こる可能性。気象庁の実況と、{forecast_reach('thns')}先までの予測です。",
    ),
    WeatherElement(
        "disaster",
        "tornado",
        "rasterTile",
        ("trns",),
        "竜巻発生確度",
        _NEAREST,
        level_scale="tornado_potential",
        description=f"竜巻などの突風の起こりやすさ。気象庁の実況と、{forecast_reach('trns')}先までの予測です。",
    ),
    WeatherElement(
        "disaster",
        "flood",
        "vectorTile",
        ("flood",),
        _FLOOD_LABEL,
        FrameRule("current"),
        level_scale="risk_levels",
        description="大雨で川があふれる危険度の高まりを、川に沿った色で示す気象庁の情報。",
    ),
    # 落雷は予測を持たない。遅れの幅は配信の遅れの実績値へ余裕を足した上限。
    WeatherElement(
        "disaster",
        "liden",
        "gridMark",
        ("liden",),
        "落雷（発生地点）",
        FrameRule("latestObservation", 20),
        description="気象庁の雷の観測が捉えた、直近の雷の発生地点。",
    ),
)


def weather_element_tile(element: WeatherElement) -> JmaTileSpec | None:
    """タイルで描く要素の配信元仕様。タイルで描かない要素はNone。

    段ごとに仕様が違っても、1つのソースが持てるズーム範囲とベクタのレイヤー名は1つだけなので、
    食い違えば`ValueError`。タイルで配らない配信要素を段に持つときも`ValueError`。"""
    if element.kind not in _TILE_KINDS:
        return None
    if not element.jma_elements:
        raise ValueError(f"タイルで描く要素に配信要素idが無い: {element.group}/{element.source}")
    specs = [jma_tile_spec(element_id) for element_id in element.jma_elements]
    shapes = {(effective_max_zoom(spec), spec.vector_layer) for spec in specs}
    if len(shapes) > 1:
        raise ValueError(f"時刻の段の間でタイルのズーム範囲が食い違う: {element.group}/{element.source} {shapes}")
    return specs[0]


class WeatherDelivery(NamedTuple):
    """配信元から取る時刻の段1つ。"""

    element_id: str
    #: その要素の行が載る時刻一覧の、配信元のパス。
    target_times_paths: tuple[str, ...]
    #: コマの配信元のパスのテンプレート（`jma_tile_specs.jma_url_template`）。
    url_template: str
    reader: TargetTimesReader
    refresh_interval_seconds: int
    #: 配信の遅れ（分）。
    data_delay_minutes: int


def weather_element_deliveries(element: WeatherElement) -> list[WeatherDelivery]:
    """配信元から取る段（近い時刻から）。MSMの格子点から描く要素は空。

    宣言の無い配信要素は`KeyError`。"""
    deliveries = []
    for element_id in element.jma_elements:
        declared = JMA_ELEMENTS[element_id]
        deliveries.append(
            WeatherDelivery(
                element_id,
                jma_target_times_paths(element_id),
                jma_url_template(element_id),
                declared.reader,
                JMA_REFRESH_INTERVAL_SECONDS[declared.path_group],
                declared.data_delay_minutes,
            )
        )
    return deliveries


def stage_first_frames(stage_frames: Sequence[Sequence[JmaFrame]]) -> list[JmaFrame | None]:
    """時刻の段（近い時刻から、各段のコマは`validtime`の順）を1本の時系列へつないだとき、各段が最初に描くコマ。
    時系列に1コマも残らない段はNone。

    各段は前の段までの最後のコマより後の時刻だけを継ぎ、途中の段が空なら、その前の段の直後から次の段が継ぐ。
    画面も同じつなぎ方で時系列を作る。"""
    first_frames: list[JmaFrame | None] = []
    last_validtime = ""
    for frames in stage_frames:
        continuing = [frame for frame in frames if frame.validtime > last_validtime]
        first_frames.append(continuing[0] if continuing else None)
        last_validtime = max([last_validtime, *(frame.validtime for frame in continuing)])
    return first_frames


def check_weather_elements(elements: Sequence[WeatherElement]) -> None:
    """要素の並びが画面で1つの意味に読めることを確かめ、読めなければ`ValueError`。

    画面は（チップ, 名前付きソース, 描き方）ごとに1つのレイヤーを作り、名前付きソース1つを1行として呼び、
    その時刻の段を1本の時系列へつなぎ、配信元から取るものは（チップ, 名前付きソース）から配信要素を引く。"""
    by_source: dict[tuple[str, str], tuple[str, FrameRule, str | None, str | None, bool]] = {}
    layers: set[tuple[str, str, str]] = set()
    fetched: set[tuple[str, str]] = set()
    for element in elements:
        name = f"{element.group}/{element.source}"
        key = (element.group, element.source)
        if (*key, element.kind) in layers:
            raise ValueError(f"チップ・名前付きソース・描き方の組が重なる: {name} {element.kind}")
        layers.add((*key, element.kind))
        shared = (element.label, element.frame_rule, element.description, element.legend_color, element.initially_hidden)
        if by_source.setdefault(key, shared) != shared:
            raise ValueError(f"同じ名前付きソースの要素で、呼び名・コマの規則・説明・凡例の色・既定で隠すかが食い違う: {name}")
        if element.legend_color is not None and element.description is None:
            raise ValueError(f"凡例の色を持つ要素に、凡例の行に出す説明が無い: {name}")
        # 災害の凡例は名前付きソースごとの行が（i）から説明を開く。
        if element.group == "disaster" and not (element.description or "").strip():
            raise ValueError(f"災害の要素に、凡例の行が開く説明が無い: {name}")
        if bool(element.jma_elements) == (element.grid_value is not None):
            raise ValueError(f"配信元から取る段とMSMの格子点で読む値の、ちょうど一方を持たない: {name}")
        if element.jma_elements:
            if key in fetched:
                raise ValueError(f"配信元から取る要素が、チップと名前付きソースで重なる: {name}")
            fetched.add(key)
        weather_element_deliveries(element)
        tile = weather_element_tile(element)
        if element.kind == "vectorTile" and (tile is None or tile.vector_layer is None):
            raise ValueError(f"配信元の地物で描く要素の段に、ベクタのレイヤー名が無い: {name}")


check_weather_elements(WEATHER_ELEMENTS)

#: 気象のまとまり（チップ）。要素の宣言から導く——並びは最初に現れた順。
WEATHER_LAYER_GROUPS: tuple[str, ...] = tuple(dict.fromkeys(element.group for element in WEATHER_ELEMENTS))
