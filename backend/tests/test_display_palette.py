"""`domain/display_palette.py`——一次属性の行に塗る色と、役割ごとの色。

入口は`resolved_display_axes`（行の色を解決した表示定義。画面へ配る形）と、その色を作る`ordered_colors`・
`nominal_colors`、役割ごとの色`SEMANTIC_COLORS`、費用の軸の識別色`cost_series_colors`。前半は架空の属性で色の配り方を、後半は本番の一次属性の宣言
（`domain/primary_attributes.py: PRIMARY_ATTRIBUTES`）に配った色が地図の上で読めること
（`docs/modules/frontend/static-map-layers.md`の配色の読み方）を確かめる。

コントラスト比はWCAG 2.xの相対輝度の比、色の離れ具合はCIE76のΔE（CIELab・D65）。どちらも公開の定義から
このファイルで計算し、実装の換算式を使わない。

ここで見ないもの:
- 一次属性の表示の宣言そのものの不変条件（行の重なり・色相の起点・種別の網羅）→ `test_registry.py`・`test_primary_attributes.py`、欠損の意味 → `test_material_catalog.py`
- 地図のレイヤー・グループ・情報源の宣言 → `test_map_display.py`
- 行の値が画面の塗り分けの式になること → 画面側のテスト
"""

import colorsys
import itertools
import math

import pytest
from hypothesis import example, given
from hypothesis import strategies as st

from app.domain import display_palette
from app.domain.display_palette import (
    BASEMAP_DARK_LIGHTNESS_RANGE,
    BASEMAP_DARK_SATURATION_SCALE,
    GROUND_CONTRAST_EXEMPTIONS,
    SEMANTIC_COLORS,
    SEMANTIC_COLORS_ON_DARK,
    cost_series_colors,
    nominal_colors,
    ordered_colors,
    resolved_display_axes,
)
from app.domain.landcover import LANDCOVER_CLASSES
from app.domain.map_display import AREA_OPACITY, HAZARD_OPACITY, LANDCOVER_OPACITY, ROAD_UNKNOWN_OPACITY
from app.domain.primary_attributes import PRIMARY_ATTRIBUTES
from app.domain.registry import DisplayAxisSpec, DisplayCategorySpec, PrimaryAttributeSpec
from app.domain.weather_display import LINEAR_RAINBAND_COLOR, PRECIPITATION_COLOR_STOPS
from app.domain.weather_elements import LEVELS_OF_SCALE

GROUND = SEMANTIC_COLORS["basemap_ground"]


def _dark_ground() -> str:
    """暗い地図の地色。HSLの明るさを反転して範囲へ収め、彩度に割合を掛ける（`BASEMAP_DARK_*`の宣言の読み方）。"""
    r, g, b = (int(GROUND[i : i + 2], 16) / 255 for i in (1, 3, 5))
    hue, lightness, saturation = colorsys.rgb_to_hls(r, g, b)
    low, high = BASEMAP_DARK_LIGHTNESS_RANGE
    channels = colorsys.hls_to_rgb(hue, low + (1 - lightness) * (high - low), saturation * BASEMAP_DARK_SATURATION_SCALE)
    return "#" + "".join(f"{round(c * 255):02x}" for c in channels)


DARK_GROUND = _dark_ground()
#: 明るい地図と暗い地図の地色と、その上に塗る色を選ぶ`on_dark`。
GROUNDS = [pytest.param(GROUND, False, id="light"), pytest.param(DARK_GROUND, True, id="dark")]
#: 分類色が地色から浮くコントラスト比（これを割ると「薄い＝対象外」と見分けられない）。
CLASS_COLOR_CONTRAST = 3.0
#: 線が地に対して見えるコントラスト比（値が無い道の線・基礎地図の細い道の縁取り）。
NO_DATA_LINE_CONTRAST = 1.5
#: 軸の中の色の離れ具合。列挙はどの2行も、順序は隣どうし。
NOMINAL_DELTA_E = 20.0
ORDERED_DELTA_E = 10.0
#: 同時に出る点のレイヤーどうしのどの2色の離れ具合。
POINT_LAYERS_DELTA_E = 10.0
#: 面の塗る段を面の濃さで重ねた色が、地から離れる具合（面の濃さの下限）。
AREA_GROUND_DELTA_E = 15.0


def rgb(color: str) -> tuple[float, float, float]:
    value = color.lstrip("#")
    return tuple(int(value[i : i + 2], 16) / 255 for i in (0, 2, 4))


def linear(channel: float) -> float:
    return channel / 12.92 if channel <= 0.04045 else ((channel + 0.055) / 1.055) ** 2.4


def contrast(a: str, b: str) -> float:
    def luminance(color):
        r, g, b_ = (linear(c) for c in rgb(color))
        return 0.2126 * r + 0.7152 * g + 0.0722 * b_

    high, low = sorted((luminance(a), luminance(b)), reverse=True)
    return (high + 0.05) / (low + 0.05)


def delta_e(a: str, b: str) -> float:
    def lab(color):
        r, g, b_ = (linear(c) for c in rgb(color))
        x = (0.4124 * r + 0.3576 * g + 0.1805 * b_) / 0.95047
        y = 0.2126 * r + 0.7152 * g + 0.0722 * b_
        z = (0.0193 * r + 0.1192 * g + 0.9505 * b_) / 1.08883

        def f(t):
            return t ** (1 / 3) if t > 216 / 24389 else (24389 / 27 * t + 16) / 116

        return 116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))

    return math.dist(lab(a), lab(b))


def over_ground(color: str, opacity: float) -> str:
    return "#" + "".join(
        f"{round((opacity * c + (1 - opacity) * g) * 255):02x}" for c, g in zip(rgb(color), rgb(GROUND), strict=True)
    )


def axis(key: str, count: int, glyphs: bool = False, **fields) -> DisplayAxisSpec:
    """`glyphs`は行ごとに違う絵記号を付ける（点の先頭の軸）。"""
    return DisplayAxisSpec(
        key=key,
        property=key,
        categories=tuple(
            DisplayCategorySpec(
                key=f"{key}{i}", label=f"行{i}", values=(f"v{i}",), description=f"行{i}の道", glyph=f"g{i}" if glyphs else None
            )
            for i in range(count)
        ),
        **fields,
    )


# --- 色の配り方 -------------------------------------------------------------------


def test_only_the_first_axis_with_a_palette_gets_colors_and_only_declared_glyphs_reach_the_screen():
    """2本目の軸（大きさで示す事故の「死亡事故か」等）に色を配ると、地図のどこにも塗られない色が凡例にだけ並ぶ。画面は行が`glyph`の
    鍵を持つかで凡例の見本を絵にするかを分けるので、持たない行に空の値を配ると、大きさだけを示す行まで絵の見本になる。"""
    attribute = PrimaryAttributeSpec(
        attr_id="attr_a",
        label="属性A",
        geometry="point",
        display_axes=(axis("main", 3, glyphs=True, palette="nominal", hue_slot=4), axis("size", 2)),
        tile_kind="poi",
    )

    main, size = resolved_display_axes(attribute)

    assert [c["color"] for c in main["categories"]] == nominal_colors(4, 3, None)
    assert [c["glyph"] for c in main["categories"]] == ["g0", "g1", "g2"]
    assert all("color" not in c and "glyph" not in c for c in size["categories"])
    assert "palette" not in main and "hue_slot" not in main


@pytest.mark.parametrize("slot", [-1, display_palette.NOMINAL_HUE_SLOTS])
def test_a_hue_slot_outside_the_wheel_is_refused(slot):
    with pytest.raises(ValueError):
        nominal_colors(slot, 3, None)


@pytest.mark.parametrize(("ground", "on_dark"), GROUNDS)
@pytest.mark.parametrize("tone", list(display_palette.NOMINAL_TONES))
def test_every_nominal_color_stands_out_from_the_ground(tone, ground, on_dark):
    """どの起点・行数・段でも、配る色はその地図の地色に対してコントラスト比3を割らない。"""
    colors = [
        color
        for slot in range(display_palette.NOMINAL_HUE_SLOTS)
        for count in range(1, 13)
        for color in nominal_colors(slot, count, tone, on_dark=on_dark)
    ]

    assert min(contrast(color, ground) for color in colors) >= CLASS_COLOR_CONTRAST


@pytest.mark.parametrize(("ground", "on_dark"), GROUNDS)
def test_every_ordered_color_stands_out_from_the_ground(ground, on_dark):
    colors = [color for count in range(1, 13) for color in ordered_colors(count, on_dark=on_dark)]

    assert min(contrast(color, ground) for color in colors) >= CLASS_COLOR_CONTRAST


def test_ordered_colors_on_the_dark_ground_keep_neighbours_apart():
    """暗い地図の上の順序の色も、隣の行どうしが見分けられる（明るい地図の色は本番の宣言の節が確かめる）。"""
    for count in range(2, 13):
        colors = ordered_colors(count, on_dark=True)
        for a, b in zip(colors, colors[1:]):
            assert delta_e(a, b) >= ORDERED_DELTA_E, (count, a, b)


EVALUATION_COLORS = [SEMANTIC_COLORS[k] for k in ("evaluation_good", "evaluation_mid", "evaluation_bad", "evaluation_extreme")]


@given(st.integers(min_value=1, max_value=200))
@example(len(display_palette.COST_SERIES_COLORS) + 1)
def test_cost_axis_colors_keep_neighbours_apart_however_many_axes(count):
    """軸を管理APIで足しても、どの軸も色を持ち、積み上げのグラフと差の棒で隣り合う軸が見分けられ、地図の負荷の塗り
    （緑→赤）と取り違えない。灰色で埋めると、増えた軸どうしと値の無い所が見分けられない。"""
    colors = cost_series_colors(count)

    assert len(colors) == count
    for a, b in zip(colors, colors[1:]):
        assert delta_e(a, b) >= ORDERED_DELTA_E, (count, a, b)
    for color in colors:
        assert min(delta_e(color, e) for e in EVALUATION_COLORS) >= NOMINAL_DELTA_E, (count, color)


def on_ground(color: str, ground: str) -> str:
    """`rgba(...)`の色は地に重ねた色にする。"""
    if not color.startswith("rgba("):
        return color
    *channels, alpha = (float(v) for v in color[5:-1].split(","))
    return "#" + "".join(
        f"{round(alpha * c + (1 - alpha) * g * 255):02x}" for c, g in zip(channels, rgb(ground), strict=True)
    )


@pytest.mark.parametrize(("ground", "on_dark"), GROUNDS)
def test_role_colors_painted_on_the_ground_stand_out_from_it(ground, on_dark):
    """縁取りを持たずに地へ直に塗る役割の色が地へ沈むと、暗い地図の参考の交通規制の点のように、出ているのに見つからない。
    下限から外す役割は宣言が理由つきで持ち、ここでは役割を名指さない（足した役割は、外す理由を書かない限り下限を当てられる）。"""
    colors, ground_name = (SEMANTIC_COLORS_ON_DARK, "dark") if on_dark else (SEMANTIC_COLORS, "light")
    held = [
        role
        for role in colors
        if ground_name not in getattr(GROUND_CONTRAST_EXEMPTIONS.get(role), "grounds", ())
    ]

    sunk = {
        role: round(ratio, 2)
        for role in held
        if (ratio := contrast(on_ground(colors[role], ground), ground)) < CLASS_COLOR_CONTRAST
    }

    assert sunk == {}
    assert set(GROUND_CONTRAST_EXEMPTIONS) <= set(SEMANTIC_COLORS)


# --- 本番の宣言 -------------------------------------------------------------------

DISPLAYED = [attr for attr in PRIMARY_ATTRIBUTES if attr.display_axes]
COLORED = [
    (attr, spec, [c["color"] for c in resolved["categories"]])
    for attr in DISPLAYED
    for spec, resolved in zip(attr.display_axes, resolved_display_axes(attr), strict=True)
    if spec.palette is not None
]


@pytest.mark.parametrize(("attr", "spec", "colors"), COLORED, ids=[f"{a.attr_id}:{s.key}" for a, s, _ in COLORED])
def test_colors_in_an_axis_stand_out_from_each_other(attr, spec, colors):
    if spec.palette == "nominal":
        pairs, threshold = itertools.combinations(colors, 2), NOMINAL_DELTA_E
    else:
        pairs, threshold = zip(colors, colors[1:]), ORDERED_DELTA_E
    for a, b in pairs:
        assert delta_e(a, b) >= threshold, (attr.attr_id, a, b)


def test_colors_of_point_layers_shown_together_are_not_too_close():
    """点のレイヤーはどれも同時にONにでき、同じ画面に並ぶ。"""
    points = [(attr.attr_id, colors) for attr, _, colors in COLORED if attr.geometry == "point"]

    assert len(points) >= 2
    for (id_a, colors_a), (id_b, colors_b) in itertools.combinations(points, 2):
        for a, b in itertools.product(colors_a, colors_b):
            assert delta_e(a, b) >= POINT_LAYERS_DELTA_E, (id_a, a, id_b, b)


def test_a_glyph_stands_out_from_the_color_of_its_row():
    """絵記号は行の色の角丸四角に載る。下地に溶けると、形で分けるはずの点が同じ四角に見える。"""
    rows = [
        (attr.attr_id, category["color"])
        for attr in DISPLAYED
        for category in resolved_display_axes(attr)[0]["categories"]
        if "glyph" in category
    ]

    assert rows
    for attr_id, color in rows:
        assert contrast(SEMANTIC_COLORS["mark_glyph"], color) >= CLASS_COLOR_CONTRAST, (attr_id, color)


def test_a_road_without_a_value_is_still_visible_on_the_ground():
    """値が無い道は`no_data`の灰を`ROAD_UNKNOWN_OPACITY`の濃さで描く。割ると、道があるのに線が無いように見える。"""
    line = over_ground(SEMANTIC_COLORS["no_data"], ROAD_UNKNOWN_OPACITY)

    assert contrast(line, GROUND) >= NO_DATA_LINE_CONTRAST


def test_minor_road_casings_stay_visible_under_rain_and_landcover():
    """細い道の縁取りは面の上に描かれず、面を重ねた地に載る。割ると、雨・土地被覆を出した所で細い道の並びが消える。"""
    casing = SEMANTIC_COLORS["basemap_minor_road_casing"]
    landcover = [cls.color for cls in LANDCOVER_CLASSES if cls.painted]
    assert landcover, "塗る土地被覆の分類が1つも無い"
    grounds = [
        GROUND,
        *(over_ground(stop.color, AREA_OPACITY) for stop in PRECIPITATION_COLOR_STOPS),
        *(over_ground(color, LANDCOVER_OPACITY) for color in landcover),
    ]

    for ground in grounds:
        assert contrast(casing, ground) >= NO_DATA_LINE_CONTRAST, ground


def test_every_painted_weather_band_stands_out_from_the_ground():
    """雨の段と線状降水帯予測は`AREA_OPACITY`、災害の塗る段は配信元のタイルの色のまま`HAZARD_OPACITY`の濃さで地に
    重なる。割ると、その段の所が何も無い所と見分けられない。"""
    hazards = [level.tile_color or level.color for levels in LEVELS_OF_SCALE.values() for level in levels if level.painted]
    assert hazards, "塗る災害の段が1つも無い"
    painted = [
        *((stop.color, AREA_OPACITY) for stop in PRECIPITATION_COLOR_STOPS),
        (LINEAR_RAINBAND_COLOR, AREA_OPACITY),
        *((color, HAZARD_OPACITY) for color in hazards),
    ]

    for color, opacity in painted:
        assert delta_e(over_ground(color, opacity), GROUND) >= AREA_GROUND_DELTA_E, color
