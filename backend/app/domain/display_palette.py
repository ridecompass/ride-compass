"""一次属性の行に塗る色を、軸の宣言（パレット・色相の起点・行数）から作る。

読み方の決まりは`docs/modules/frontend/static-map-layers.md`「地図全体で共有する配色の
読み方」。ここはその決まりを実装する1箇所で、**色の表を持たない**。

色はCIELCh（明度・彩度・色相）で作る。明度をそろえると、どの色相も基礎地図の背景に対して
同じだけ浮く（HSLの明度は色相ごとに見た目の明るさが違い、黄緑だけが背景へ沈む）。
"""

import math
from typing import Literal, NamedTuple

from app.domain.registry import PrimaryAttributeSpec

#: 明度の上限。**基礎地図の背景（`SEMANTIC_COLORS["basemap_ground"]`）に対してコントラスト比3:1を割らない明るさ**
#: ——これより明るい分類色は「薄い＝対象外」の表現と見分けられない。
_MAX_LIGHTNESS = 58.0

#: 順序のある分類（幹線→細街路）。明度で順序を示し、色相も並びに沿って動かす（明度だけの濃淡は、上限の明度の下では
#: 隣どうしが近く、どれも暗い灰に見える）。色相は評価の配色（緑〜赤）を避けて赤紫→水色に限る——観測された事実の
#: 分類を良し悪しの色で読ませない。暗い端は黒と見分けられる所で止める。
_ORDERED_HUE_RANGE_DEG = (350.0, 205.0)
_ORDERED_LIGHTNESS_RANGE = (26.0, 56.0)
#: 暗い地図の上の範囲。暗い地（`BASEMAP_DARK_LIGHTNESS_RANGE`の上端へ反転した地色）に対してコントラスト比3:1を割らない所から
#: 始め、行を足しても隣どうしを上の範囲より離す。
_ORDERED_LIGHTNESS_RANGE_ON_DARK = (46.0, 82.0)
#: 上の範囲の両端（並びの先頭・末尾の行）の色を、画面で呼ぶ名前。地図の説明の文が差し込む。範囲を変えたら、ここも変える。
_ORDERED_END_COLOR_NAMES: tuple[str, str] = ("濃い赤紫", "明るい水色")
#: 目標の彩度。暗い側の色相によってはsRGBに収まらないので、収まるところまで下げる（`_fit_chroma`）。
_ORDERED_CHROMA = 45.0

#: 順序を持たない列挙。明度と彩度は軸の中で1つに固定し（軸の`tone`の段）、**軸の行へ色相環を等分して配る**——連番の
#: 色相を当てると、同じ軸の行どうしが最も見分けにくい隣の色相になる。起点は軸が
#: `hue_slot`（12分割の枠）で宣言する。
NOMINAL_HUE_SLOTS = 12
_NOMINAL_START_HUE_DEG = 255.0
_NOMINAL_CHROMA = 28.0
#: 明度と彩度の段（軸の`tone`）。同時に出る点のレイヤーどうしは色相の起点を変えても色相環の上で
#: 近い色が残るので、レイヤーごとに明度を変えて離す。暗い段は色相によってsRGBに収まらない
#: （水色〜青）ので、そこだけ収まるところまで彩度を下げる（`_fit_chroma`）。鮮やかな段は明度を標準のまま
#: 彩度で離す——明度は上を地色とのコントラストが、下を絵記号の白との見分けが決め、明度だけでは段が足りない。
NOMINAL_TONES: dict[str | None, tuple[float, float]] = {
    None: (52.0, _NOMINAL_CHROMA),
    "dark": (42.0, _NOMINAL_CHROMA),
    "light": (_MAX_LIGHTNESS, _NOMINAL_CHROMA),
    "vivid": (52.0, 40.0),
}
#: 暗い地図の上の、列挙の明度の下限。暗い地に対してコントラスト比3:1を割らない明るさで、これより暗い段だけを持ち上げる。
_MIN_NOMINAL_LIGHTNESS_ON_DARK = 46.0


def _lch_hex(lightness: float, chroma: float, hue_deg: float) -> str:
    """CIELCh（D65）→ sRGBの16進。色域を外れる組み合わせは黙って丸めずに止める。"""
    a = chroma * math.cos(math.radians(hue_deg))
    b = chroma * math.sin(math.radians(hue_deg))
    fy = (lightness + 16) / 116
    fx, fz = fy + a / 500, fy - b / 200

    def f_inv(t: float) -> float:
        return t**3 if t**3 > 216 / 24389 else (116 * t - 16) / (24389 / 27)

    x, y, z = f_inv(fx) * 0.95047, f_inv(fy), f_inv(fz) * 1.08883
    linear = (
        3.2406 * x - 1.5372 * y - 0.4986 * z,
        -0.9689 * x + 1.8758 * y + 0.0415 * z,
        0.0557 * x - 0.2040 * y + 1.0570 * z,
    )
    channels = [12.92 * c if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055 for c in linear]
    if any(not -0.001 <= c <= 1.001 for c in channels):
        raise ValueError(f"sRGBの色域外: L*={lightness} C*={chroma} h={hue_deg % 360:.0f}")
    return "#" + "".join(f"{round(min(1.0, max(0.0, c)) * 255):02x}" for c in channels)


def _fit_chroma(lightness: float, chroma: float, hue_deg: float) -> str:
    """指定の明度・色相で、sRGBに収まる最も高い彩度（整数刻み）の色。"""
    for candidate in range(int(chroma), -1, -1):
        try:
            return _lch_hex(lightness, float(candidate), hue_deg)
        except ValueError:
            continue
    raise ValueError(f"彩度0でも色域外: L*={lightness} h={hue_deg % 360:.0f}")


def ordered_colors(count: int, on_dark: bool = False) -> list[str]:
    """順序のある分類の色。並びの位置が意味を持つので、行数ぶんを一度に作る。`on_dark`は暗い地図の上に塗る色。"""
    (l_low, l_high) = _ORDERED_LIGHTNESS_RANGE_ON_DARK if on_dark else _ORDERED_LIGHTNESS_RANGE
    (h_start, h_end) = _ORDERED_HUE_RANGE_DEG
    positions = [0.5] if count == 1 else [i / (count - 1) for i in range(count)]
    return [
        _fit_chroma(l_low + (l_high - l_low) * p, _ORDERED_CHROMA, h_start + (h_end - h_start) * p) for p in positions
    ]


def ordered_ends_phrase(first_label: str, last_label: str) -> str:
    """順序のある分類の、先頭の行と末尾の行の名前から組む色の向きの文。"""
    dark, light = _ORDERED_END_COLOR_NAMES
    return f"「{first_label}」が{dark}、「{last_label}」が{light}"


def nominal_colors(hue_slot: int, count: int, tone: str | None, on_dark: bool = False) -> list[str]:
    """順序を持たない列挙の1軸ぶん。起点から色相環を行数で等分する。**同じ起点・同じ行数・同じ段なら
    常に同じ色**（行を足すと、その軸の色は配り直される）。`on_dark`は暗い地図の上に塗る色。"""
    if not 0 <= hue_slot < NOMINAL_HUE_SLOTS:
        raise ValueError(f"色相の起点は0〜{NOMINAL_HUE_SLOTS - 1}: {hue_slot}")
    start = _NOMINAL_START_HUE_DEG + (360.0 / NOMINAL_HUE_SLOTS) * hue_slot
    lightness, chroma = NOMINAL_TONES[tone]
    if on_dark:
        lightness = max(lightness, _MIN_NOMINAL_LIGHTNESS_ON_DARK)
    return [_fit_chroma(lightness, chroma, start + 360.0 * i / count) for i in range(count)]


#: 信号の停止の赤。自転車が関わる事故の印も同じ赤にし、その他の事故と見分ける。
_STOP_RED = "#e2453c"

#: 役割ごとの色。名前は「どこで使うか」ではなく「何を意味するか」で付ける——使い場所で
#: 名前を付けると、同じ意味の色が使い場所の数だけ増える。
SEMANTIC_COLORS: dict[str, str] = {
    # 評価（2次）。良い側から悪い側への順序を持つ唯一の配色。中ほどと最も悪い側に中継点を置き、色相とともに明度も
    # 動かす——良い・悪いの2色を色相だけで補間すると、良い側の2段がどちらも緑に見える。
    "evaluation_good": "#16a34a",
    "evaluation_mid": "#eab308",
    "evaluation_bad": "#dc2626",
    "evaluation_extreme": "#7f1d1d",
    # 符号を持つ材料（勾配）の下り側。0を境に別方向へ伸ばし、上り側は評価の配色をそのまま使う。
    "signed_descent": "#0284c7",
    # **取得中と対象外は見分けられる明度差を保つ**（同じに見えると「壊れている」と読まれる）。
    "no_data": "#9ca3af",
    "loading": "#d1d5db",
    "hidden": "rgba(0,0,0,0)",
    # 利用者が作った線。基礎地図の主要道路（暖色系）に溶け込まない寒色を参考線に、
    # 乗り換えと合成には暖色を使う。
    "route_candidate": "#64748b",
    "route_selected_halo": "#1e3a8a",
    "route_casing": "rgba(15, 23, 42, 0.8)",
    "route_splice": "#c2612b",
    "route_arrow": "#ffffff",
    "route_arrow_halo": "#111827",
    # 走行ログで見返す、実際に走った線。予定の線（参考線・乗り換え・合成）と見分ける。
    "ride_track": "#1d4ed8",
    # 記号の縁取り。天気の印（風の矢印・落雷）は、線の色の外に白い縁（mark_stroke）、その外に暗い細線（mark_halo）を引く。
    "mark_halo": "rgba(31, 41, 55, 0.85)",
    "mark_stroke": "#ffffff",
    # 点の角丸四角に載せる絵記号。下地の行の色に対してコントラスト比3:1を割らない。
    "mark_glyph": "#ffffff",
    # 色で段を示さない天気の印（落雷）の線。
    "mark_ink": "#262626",
    # 基礎地図（OpenFreeMap liberty）の背景色。配信元のスタイルが持つ値の写しで、分類色の
    # 明度の上限（`_MAX_LIGHTNESS`）はこれを基準にする——分類色は地図の上では常にこの地に載る。
    "basemap_ground": "#f8f4f0",
    # 基礎地図の細い道の縁取りの描き替え。配信元の薄い灰は面を重ねた地に溶けるので濃くし、主要な道より目立たないよう、
    # 雨・土地被覆を重ねた地でも線が見えるコントラスト比を保つ明るさに留める。
    "basemap_minor_road_casing": "#8f8c88",
    # 大きさだけで意味を示す行（事故の「死亡事故か」）の見本。地図の点の色はこの行では決まらない
    # ことを、どの分類色とも違う灰で示す。
    "legend_size_only": "#6b7280",
    # 押せるだけで見えない線。不透明度0で塗るが、値を省くとMapLibreが既定色で描く。
    "hit": "#000000",
    # 詳細を見ている1本の強調。どの分類の色とも重ならない色にする。
    "inspected": "#f59e0b",
    # 「値が無い」と「この軸の対象外」を見分けるため、no_dataより青寄りにする。
    "neutral": "#94a3b8",
    # 地点のピン。台（丸）はどの役割も同じ色で、地図はダークの表示でも明るいので、テーマによらず白にする。
    # 役割は台の上の記号の色で見分ける。
    "pin_face": "#ffffff",
    "pin_origin": "#e11d48",
    "pin_origin_unresolved": "#9ca3af",
    "pin_waypoint": "#2563eb",
    "pin_destination": "#059669",
    # 道のりのグラフ・地図で選んだ区間の範囲の縁取り。ルートの線の下に敷いても線の色（評価・候補・乗り換え）に溶けない紫にする。
    "selected_section": "#7c3aed",
    # 道路タブで好む・避けるにした道の両脇の線。負荷の塗り（緑→赤）・選んだ区間の紫・乗り換えの橙と重ならない色にする。
    "avoidance_preferred": "#0d9488",
    "avoidance_avoided": "#db2777",
    # 道路タブを地図で見ている間に、道路タブの段ごとに道を塗る線。灰色に薄めた基礎地図の上で段を読ませるので、
    # 好む＝緑・避ける＝橙・通らない＝赤の信号の並びにし、「少し」の段は同じ色相の薄い色にする（通るは塗らない）。詳細を見ている道の強調（`inspected`）の黄みと
    # 離すため、避けるは赤寄りの橙。
    "road_avoidance_prefer": "#16a34a",
    "road_avoidance_slight_prefer": "#86efac",
    "road_avoidance_slight_avoid": "#fdba74",
    "road_avoidance_avoid": "#ea580c",
    "road_avoidance_exclude": "#dc2626",
    # 自転車がいつも通れない道の縞（赤白。工事の柵と同じ模様で「入るな」と読ませる）と、一方通行の道の走れる向きの帯（一方通行の
    # 標識と同じ青の帯に白の山形）。どちらも道にかぶせる模様で、ほかの層の線の色（負荷の緑〜赤・道の区分の色）と模様で見分ける。
    "legal_stripe": "#dc2626",
    "legal_stripe_gap": "#ffffff",
    "one_way_band": "#1d4ed8",
    "one_way_chevron": "#ffffff",
    # 警察の台帳（JARTIC）の写しの交通規制（参考の層）。ルートが守る法規の赤・青と見分け、負荷の緑〜赤・道の区分の色・選んだ区間の
    # 紫（`selected_section`）・避ける道の桃色（`avoidance_avoided`）とも離した暗い赤紫。
    "regulation_reference": "#86198f",
    # 地点の検索で探した候補の番号の点。地点のピン（白い台）と見分けるよう塗りの丸にし、選んでいる候補はピンの役割の色・
    # ルートの線の色のどれとも重ならない色で塗る。
    "place_candidate": "#334155",
    "place_candidate_picked": "#be185d",
    # 停止要因の点の絵。日本の道路標識・信号機の色に寄せ、何の点かを形と色で直感的に読ませる（点の区分の色とは別）。
    "sign_regulatory": "#d8262e",
    "sign_regulatory_text": "#1a3c8c",
    "sign_warning": "#f5c518",
    "sign_ink": "#222222",
    "sign_face": "#ffffff",
    "sign_post": "#555555",
    "signal_go": "#1ea56c",
    "signal_caution": "#f2c230",
    "signal_stop": _STOP_RED,
    # 事故の点の絵（ぶつかった印）。
    "crash": "#f08a24",
    "crash_bicycle": _STOP_RED,
}

#: 暗い地図の基礎地図。配信元のスタイル（liberty）の塗りの色を、色相を残して明るさを反転して作る（反転の式は画面の
#: `features/map/basemapTheme.ts: darkHsl`）。明るさの範囲は、HSLの明るさ（0〜1）で、最も明るい塗り（地色）と最も暗い塗り
#: （文字）の行き先。下端はまぶしさを抑えるため黒の手前に置き、上端は1にすると反転した文字が白く光るので抑える。彩度の割合を
#: 掛けないと、反転した暗い色が地図の上で浮く。
BASEMAP_DARK_LIGHTNESS_RANGE: tuple[float, float] = (0.07, 0.85)
BASEMAP_DARK_SATURATION_SCALE = 0.6
#: 暗い地図の基礎地図の絵の印（道の番号の標識・バス停・施設の印等）の不透明度に掛ける割合。絵は画像で色を変えられないので、
#: 透かして暗い地へ沈める（1のままだと白い標識が暗い地図の上で光る）。
BASEMAP_DARK_ICON_OPACITY_SCALE = 0.5
#: 道路タブを地図で見ている間の、灰色に薄めた基礎地図。地の明るさ（明るい地図・暗い地図）で作った塗りの色の彩度に割合を
#: 掛け、明るさを地色（`SEMANTIC_COLORS["basemap_ground"]`を同じ地の明るさで作った色）の明るさへ割合だけ寄せる（生成物
#: `palette.json`の`basemap_muted`で配り、当てるのは画面）。地色へ寄せるので、暗い地図と重ねても暗いまま薄まる。絵の印は色を
#: 変えられないので、不透明度に割合を掛けて沈める。
BASEMAP_MUTED_SATURATION_SCALE = 0.1
BASEMAP_MUTED_GROUND_PULL = 0.5
BASEMAP_MUTED_ICON_OPACITY_SCALE = 0.4

#: 暗い地図の上の役割の色。暗い地に対してコントラスト比3:1を割る色だけを差し替える（差し替えない色は`GROUND_CONTRAST_EXEMPTIONS`）。
SEMANTIC_COLORS_ON_DARK: dict[str, str] = {
    **SEMANTIC_COLORS,
    # 暗い地では明るいほど目に立つので、最も悪い側は暗くせず明るいローズへ寄せる。
    "evaluation_extreme": "#fb7185",
    "route_selected_halo": "#93c5fd",
    # 帯の中の白い山形とも見分けられる明るさに留める。
    "one_way_band": "#3b82f6",
    # 縞の隙間の白・曲がる所の白抜きの丸とも見分けられる明るさに留める。
    "regulation_reference": "#d946ef",
}

MapGround = Literal["light", "dark"]
_BOTH_GROUNDS: tuple[MapGround, ...] = ("light", "dark")


class GroundContrastExemption(NamedTuple):
    """役割の色を、地図の地に対する下限から外す地（`grounds`）と、その理由（`reason`）。"""

    grounds: tuple[MapGround, ...]
    reason: str


#: 地図の地に対する下限から外す役割。ここに無い役割は、縁取りを持たずに地図の地へ直に塗る色として、明るい地図の地
#: （`basemap_ground`）に`SEMANTIC_COLORS`の色が、暗い地図の地（`BASEMAP_DARK_*`で作った地色）に`SEMANTIC_COLORS_ON_DARK`の色が、
#: コントラスト比3:1を割らない。外す理由は、地に直に塗らないか、その地図に描かないか、利用者が選んだ見え方を下限より優先するかの
#: どれかで、役割を足すときは下限に届く色を選ぶか、ここへ理由を書く。
GROUND_CONTRAST_EXEMPTIONS: dict[str, GroundContrastExemption] = {
    # 意味を明るさで示す色。濃くして下限に届かせると、黄がからし色・茶色になり、「少し」の段が隣の段の色に寄る。
    "evaluation_mid": GroundContrastExemption(("light",), "評価の中ほどの黄は、濃くすると良い側・悪い側と見分けにくくなる"),
    "inspected": GroundContrastExemption(("light",), "詳細を見ている道の黄は、濃くすると道路タブの避けるの橙に寄る"),
    "road_avoidance_slight_prefer": GroundContrastExemption(("light",), "「少し好む」は好むの緑の薄い色で段を示す"),
    "road_avoidance_slight_avoid": GroundContrastExemption(("light",), "「少し避ける」は避けるの橙の薄い色で段を示す"),
    # 地に直に塗らない色。
    "no_data": GroundContrastExemption(("light",), "値が無い道は薄く描き、線が見える下限を別に持つ"),
    "neutral": GroundContrastExemption(("light",), "ルートの線の色で、暗い縁取りの上に描く"),
    "ride_track": GroundContrastExemption(("dark",), "走行ログの地図は明るい地図だけで描く"),
    "loading": GroundContrastExemption(_BOTH_GROUNDS, "地図に塗る所が無い"),
    "hidden": GroundContrastExemption(_BOTH_GROUNDS, "透明で、何も描かない"),
    "hit": GroundContrastExemption(_BOTH_GROUNDS, "不透明度0で塗る当たり"),
    "basemap_ground": GroundContrastExemption(_BOTH_GROUNDS, "地そのものの色"),
    "route_casing": GroundContrastExemption(_BOTH_GROUNDS, "線の外の縁取りで、地との差は中の線との明暗が持つ"),
    "route_arrow_halo": GroundContrastExemption(_BOTH_GROUNDS, "白い矢印の縁取り"),
    "mark_halo": GroundContrastExemption(_BOTH_GROUNDS, "白い縁の外の暗い細線"),
    "mark_stroke": GroundContrastExemption(_BOTH_GROUNDS, "印の線の外の白い縁で、外に暗い細線を引く"),
    "mark_ink": GroundContrastExemption(_BOTH_GROUNDS, "白い縁と暗い細線の内側に塗る印の線"),
    "route_arrow": GroundContrastExemption(_BOTH_GROUNDS, "ルートの線の上に描く矢印"),
    "mark_glyph": GroundContrastExemption(_BOTH_GROUNDS, "点の角丸四角の上に載る絵記号"),
    "pin_face": GroundContrastExemption(_BOTH_GROUNDS, "地点のピンの台で、影で地から浮く"),
    "pin_origin_unresolved": GroundContrastExemption(_BOTH_GROUNDS, "地点のピンの白い台の上の記号"),
    "place_candidate": GroundContrastExemption(_BOTH_GROUNDS, "白い縁取りで地から浮く候補の丸の塗り"),
    "place_candidate_picked": GroundContrastExemption(_BOTH_GROUNDS, "白い縁取りで地から浮く候補の丸の塗り"),
    "legal_stripe_gap": GroundContrastExemption(_BOTH_GROUNDS, "縞の模様の中で、対の色と交互に塗る"),
    "one_way_chevron": GroundContrastExemption(_BOTH_GROUNDS, "帯の模様の中で、帯の色の上に描く山形"),
    **{
        role: GroundContrastExemption(_BOTH_GROUNDS, "点の絵の中で、絵の台の上に載る色")
        for role in ("sign_regulatory_text", "sign_warning", "sign_ink", "sign_face", "sign_post", "signal_go",
                     "signal_caution", "crash")
    },
}

#: 費用の軸の識別色。費用の軸の一覧の順に当てる。
#: 地図の負荷の塗り（評価の配色の緑→赤）と取り違えないよう赤・緑・黄・橙を使わず、隣り合う2色が色覚の違いでも、明るい地・
#: 暗い地のどちらでも見分けられる並び（データの見せ方の検証の道具で確かめた）。
COST_SERIES_COLORS: tuple[str, ...] = ("#2a78d6", "#d9669a", "#6a55dc", "#139ab3", "#9c6a2c", "#b956c2")
#: 軸が上の並びより多いときに作る色。色相は評価の配色（緑〜赤）を避けて青緑→赤紫に限り、並びの順に進める。隣どうしは
#: 色相の差が軸の数とともに縮むので、明度を2段で交互にして離す（色覚の違いでも明度の差は残る）。
_COST_SERIES_HUE_RANGE_DEG = (205.0, 355.0)
_COST_SERIES_LIGHTNESS_STEPS = (44.0, _MAX_LIGHTNESS)
_COST_SERIES_CHROMA = 50.0


def cost_series_colors(count: int) -> list[str]:
    """費用の軸`count`本の識別色（一覧の順）。確かめた並びに収まればその先頭を、超えれば全部の軸の色を作り直す
    ——確かめた色に作った色を継ぎ足すと、継ぎ目の2色が見分けられる保証が無い。"""
    if count <= len(COST_SERIES_COLORS):
        return list(COST_SERIES_COLORS[:count])
    (h_start, h_end) = _COST_SERIES_HUE_RANGE_DEG
    return [
        _fit_chroma(
            _COST_SERIES_LIGHTNESS_STEPS[i % len(_COST_SERIES_LIGHTNESS_STEPS)],
            _COST_SERIES_CHROMA,
            h_start + (h_end - h_start) * i / (count - 1),
        )
        for i in range(count)
    ]


def resolved_display_axes(attr: PrimaryAttributeSpec) -> list[dict]:
    """行の色を解決した表示定義。**色は宣言に無い**ので、配る直前にここで決める。

    色を持つのは`palette`を宣言した軸（先頭の軸）の行だけで、他の軸の行は`color`を持たない
    ——地図が塗らない色を配ると、凡例がそれを色見本として出す。"""
    axes = []
    for axis in attr.display_axes:
        count = len(axis.categories)
        if axis.palette == "ordered":
            colors: list[str | None] = list(ordered_colors(count))
        elif axis.palette == "nominal":
            colors = list(nominal_colors(axis.hue_slot or 0, count, axis.tone))
        else:
            colors = [None] * count
        axes.append(
            {
                **axis.model_dump(exclude={"categories", "palette", "hue_slot", "tone"}),
                "categories": [
                    {**c.model_dump(exclude_none=True), **({} if color is None else {"color": color})}
                    for c, color in zip(axis.categories, colors, strict=True)
                ],
            }
        )
    return axes
