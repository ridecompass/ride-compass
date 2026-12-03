"""探索に効かせる曲がる所の禁止（`domain/traffic_regulation.py: RegulationPlace.TURN`）を、地図の路面タイルに載せる通れる向きの標識にする。

標識は、禁止の曲がりを持つ入る区間（入る向きの行）ごとに1つ、その区間が入る交差点の位置に置く。通れる向きは、交差点から出る行のうち
禁止の出る行と、入る区間を折り返す行を除いたものの向き。標識は入る区間が交差点へ入る直前の向きを持ち、通れる向きはその向きから
見た左・直進・右で表す（道の上のどこに描くかと、向きに合わせて回すのは受け取る側が決める）。左・直進・右では禁止を表せない入る区間
（禁止の出口と通れる出口が同じ向きに入る・禁止の出口が折り返しだけ）には、誤った向きを示さないよう標識を作らない。禁止の曲がりは
探索と同じ判断で決める（`domain/timed_regulations.py: prohibited_turns`）。
"""

import itertools
from collections.abc import Collection, Mapping
from dataclasses import dataclass
from datetime import datetime
from types import MappingProxyType

import numpy as np
import shapely

from app.domain.geo import to_degrees, turn_deg
from app.domain.map_display import TURN_SIGN_MIN_ZOOM
from app.domain.road_network import RoadNetwork, edge_key
from app.domain.timed_regulations import prohibited_turns, turn_rows

#: 路面タイルの標識の点が載せるプロパティ。通れる向きの組（`TURN_SIGN_VALUES`の鍵）と、入る向き（度。北が0で時計回り）。
TURN_SIGN_PROPERTY = "turn-sign"
TURN_SIGN_BEARING_PROPERTY = "turn-sign-bearing"
#: 通れる向き→組の文字。左・直進・右の順。
TURN_SIGN_ARROWS: Mapping[str, str] = MappingProxyType({"left": "l", "straight": "s", "right": "r"})


def _sign_value(kinds: Collection[str]) -> str:
    """通れる向き`kinds`の組の値（`TURN_SIGN_ARROWS`の文字を、その並びでつないだもの）。"""
    return "".join(letter for kind, letter in TURN_SIGN_ARROWS.items() if kind in kinds)


#: 標識の値になりうる組の全部と、それぞれの通れる向き（`TURN_SIGN_ARROWS`の並び）。受け取る側は組ごとの絵をここから作る。
TURN_SIGN_VALUES: Mapping[str, tuple[str, ...]] = MappingProxyType({
    _sign_value(kinds): kinds
    for count in range(1, len(TURN_SIGN_ARROWS) + 1) for kinds in itertools.combinations(TURN_SIGN_ARROWS, count)})
#: 入る向きとの差がこの角度（度）の内の出る向きを直進とし、外は差の符号で左・右に分ける。
# 探索の曲がりの種類の幅（較正値`turn.straight_max_deg`）とは別に持つ: あちらは待ちの秒の当てはまりで管理画面から動かす値で、
# 配布の規制を絵にした標識の矢印を、待ちの較正のたびに変えて地図のタイルを焼き直す理由が無い。
TURN_SIGN_STRAIGHT_MAX_DEG = 45.0


@dataclass(frozen=True)
class TurnSigns:
    """標識ごとの位置（経度・緯度）と、入る向き（度）と、通れる向きの組（`TURN_SIGN_PROPERTY`の値）。"""

    lon: np.ndarray
    lat: np.ndarray
    bearing_deg: np.ndarray
    arrows: tuple[str, ...]


def _arrow_kinds(delta_deg: np.ndarray) -> list[str]:
    """入る向きから出る向きへの曲がりの角度（`turn_deg`）ごとの、通れる向き（`TURN_SIGN_ARROWS`の鍵）。"""
    return ["straight" if abs(delta) <= TURN_SIGN_STRAIGHT_MAX_DEG else "left" if delta < 0 else "right"
            for delta in delta_deg.tolist()]


def draws_turn_signs(z: int) -> bool:
    """ズーム`z`の路面タイルが標識を載せるか（引いた縮尺では、交差点ごとの標識が道の線より混み合うので載せない）。"""
    return z >= TURN_SIGN_MIN_ZOOM


def turn_signs(network: RoadNetwork, z: int, rows: np.ndarray, at: datetime | None) -> TurnSigns:
    """ズーム`z`の路面タイルの、そのズームで描く道路網の行`rows`（昇順）の中の曲がる所の禁止の標識（`draws_turn_signs`でないズーム
    では無し）。時刻`at`に効く組で禁止を決め、渡さなければ時刻で変わらない組だけで決める（道路網を組むときと同じ）。交差点から
    出る行も`rows`の中から探すので、交差点が`rows`の範囲の外にあると、通れる向きが欠けうる。"""
    empty = TurnSigns(lon=np.zeros(0), lat=np.zeros(0), bearing_deg=np.zeros(0), arrows=())
    if not draws_turn_signs(z):
        return empty
    rows = np.asarray(rows, dtype=np.int64)
    entry_at, exit_at, regulation = turn_rows(network, rows)
    prohibited = prohibited_turns(network, regulation, None if at is None else (at, at))
    entry_at, exit_at = entry_at[prohibited], exit_at[prohibited]
    if not len(entry_at):
        return empty
    edge_from = np.asarray(network.edge_from)[rows]
    keys = edge_key(np.asarray(network.edge_way_id)[rows], np.asarray(network.edge_segment)[rows])
    start_bearing = np.asarray(network.edge_start_bearing_deg, dtype=np.float64)[rows]
    junctions: list[int] = []
    bearings: list[float] = []
    arrows: list[str] = []
    for entering in np.unique(entry_at).tolist():
        junction = int(network.edge_to[rows[entering]])
        leaving = np.flatnonzero(edge_from == junction)
        leaving = leaving[keys[leaving] != keys[entering]]
        banned = np.isin(leaving, exit_at[entry_at == entering])
        bearing = float(network.edge_end_bearing_deg[rows[entering]])
        kinds = np.asarray(_arrow_kinds(turn_deg(np.full(len(leaving), bearing), start_bearing[leaving])), dtype=object)
        allowed = set(kinds[~banned].tolist())
        if not allowed or not banned.any() or allowed & set(kinds[banned].tolist()):
            continue
        junctions.append(junction)
        bearings.append(bearing)
        arrows.append(_sign_value(allowed))
    nodes = np.asarray(junctions, dtype=np.int64)
    return TurnSigns(lon=to_degrees(np.asarray(network.node_lon_e7)[nodes]), lat=to_degrees(np.asarray(network.node_lat_e7)[nodes]),
                     bearing_deg=np.asarray(bearings, dtype=np.float64), arrows=tuple(arrows))


def turn_sign_features(network: RoadNetwork, z: int, rows: np.ndarray,
                       at: datetime | None) -> tuple[list[str], list[bytes], dict[str, dict[str, str | float]]]:
    """標識（`turn_signs`）を路面タイルのフィーチャーにした、鍵と点の形（経度・緯度の WKB）と、鍵→プロパティ→値。鍵はタイルの中で
    形と値を結ぶだけのもので、`turn-sign-`で始まる。"""
    signs = turn_signs(network, z, rows, at)
    keys = [f"turn-sign-{i}" for i in range(len(signs.arrows))]
    values: dict[str, dict[str, str | float]] = {
        key: {TURN_SIGN_PROPERTY: arrows, TURN_SIGN_BEARING_PROPERTY: bearing}
        for key, arrows, bearing in zip(keys, signs.arrows, signs.bearing_deg.tolist(), strict=True)}
    return keys, np.asarray(shapely.to_wkb(shapely.points(signs.lon, signs.lat))).tolist(), values
