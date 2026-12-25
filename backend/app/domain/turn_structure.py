"""辺基準グラフの遷移構造（状態＝有向区間、遷移＝ターン）と、遷移ごとのターンの時間（秒）・漕ぎ出しの回数・案内する曲がり。

右左折の費用はNodeに閉じず「どの区間から入ってどの区間へ出るか」で決まるため、状態をNodeではなく有向区間にする。
遷移はグラフを物理展開せず`domain/search_graph.py: CsrGraphStructure`から導く。
"""
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from enum import IntEnum
from itertools import product

import numpy as np
from numba import njit
from numba.extending import register_jitable

from app.domain.geo import turn_deg
from app.domain.search_graph import EDGE_VALUE_DTYPE, SEARCH_INDEX_DTYPE, CsrGraphStructure, LazyRoadGraph, range_positions
from app.domain.stop_events import (
    MOVEMENTS,
    REFERENCE_PASSAGES,
    SIGNALS,
    SIZES,
    STANDINGS,
    WAIT_PASSAGES,
    Passage,
    wait_event_name,
)
from app.domain.traffic import INTERSECTION_DEGREE_THRESHOLD, MAJOR_CROSSING_MIN_RANK, NO_EVENT, StopEvent, stop_event
from app.domain.tuning import Tuning


@dataclass(frozen=True)
class TurnCostSpec:
    """曲がる所の止まる出来事（`domain/traffic.py: StopEvent`）と、直進とみなす方位差の上限（度）。

    曲がる所の時間は、曲がりの減速の層（`slow_left`・`slow_right`）と待ちの表（`waits`）の和（`domain/stop_events.py`）。
    割合・待ち・直進とみなす方位差は、いずれも走ってみて決める値のため`domain/tuning.py`が宣言する。既定を組み立てるのは
    `turn_cost`で、ここにフィールドの既定値は置かない——既定が分かれると、片方だけが変わる。
    """

    slow_left: StopEvent
    slow_right: StopEvent
    uturn: StopEvent
    # 走る道から押して歩く・担いで運ぶ道へ入る遷移の、降りて乗る出来事。
    dismount: StopEvent
    straight_max_deg: float
    # 待ちの表の全部の升（信号, 大きさ, 立場, 動き）→ 出来事。基準の通り方（`REFERENCE_PASSAGES`）は何も起きない出来事。
    waits: Mapping[Passage, StopEvent]


def turn_cost(tuning: Tuning) -> TurnCostSpec:
    """較正値`tuning`で組み立てた曲がる所の出来事。"""
    return TurnCostSpec(
        slow_left=stop_event("turn", "slow_left", tuning),
        slow_right=stop_event("turn", "slow_right", tuning),
        uturn=stop_event("turn", "uturn", tuning),
        dismount=stop_event("turn", "dismount", tuning),
        straight_max_deg=tuning.value("turn.straight_max_deg"),
        waits={**{passage: NO_EVENT for passage in REFERENCE_PASSAGES},
               **{passage: stop_event("turn", wait_event_name(passage), tuning) for passage in WAIT_PASSAGES}},
    )


@dataclass
class TurnExpandedStructure:
    """有向Edgeを状態、ターンを辺として見た構造。

    `CsrGraphStructure`と同じくEdgeの重みは持たない（リクエストごとに変わるため）。グラフを
    物理的に作り直さず、遷移は`CsrGraphStructure`から導く——ターンの費用はノード側の性質
    （方位差・信号の有無）だけで決まり、状態の数を増やさずに表せる。行＝遷移元の状態
    （区間の番号）、列＝遷移先の状態で、起点には依存しない。
    """

    state_count: int
    # 状態ごとの遷移範囲。長さ state_count + 1。
    indptr: np.ndarray
    # 遷移先の状態（区間の番号）。
    target_state: np.ndarray
    # 遷移ごとの曲がる所の時間（秒。割合 × 待ちの和）。予想時間と時刻の通過が読み、利用者の好みで変わらない。罰
    # （`PENALTY_TURNS`）は実際に失う時間ではないので入れず、遷移の費用を組む所が種類から足す（`turn_search_seconds`）。
    turn_seconds: np.ndarray
    # 遷移ごとの漕ぎ出しを、止まる出来事の回数に換えた期待値（体力の慣性の費目）。構造は利用者に依らない値だけを持ち、
    # 費用は探索の呼び手が遷移ごとの配列として渡す（`domain/routing.py`の`transition_cost`）。
    turn_kickoffs: np.ndarray
    # 遷移ごとの、案内する曲がりの種類（`TurnKind`の値）。案内しない遷移は直進。
    turn_kind: np.ndarray
    # 状態（有向Edge）の始点・終点Node index。
    edge_from: np.ndarray
    edge_to: np.ndarray
    # 状態ごとの、始点のそばの向きと終点のそばの向き（真北から時計回りの度）。曲がりを測った向きで、曲がる所の
    # 交差点に集まる道の向きも同じ値から読む。
    start_bearing_deg: np.ndarray
    end_bearing_deg: np.ndarray
    # 逆向き（転置）の遷移。目的地から遡る木が使う。最初に要求されたときだけ組む
    # （前向きだけの探索では要らないため）。
    _reverse: tuple[np.ndarray, np.ndarray, np.ndarray] | None = field(
        default=None, repr=False, compare=False
    )

    def entries_along(self, path: Sequence[int]) -> list[int | None]:
        """経路`path`（区間の番号の並び）の隣り合う区間の遷移が、遷移の列のどこにあるか（区間の数−1個）。遷移が無ければNone。"""
        return [None if entry < 0 else int(entry) for entry in self.transitions_between(path[:-1], path[1:])]

    def transitions_between(self, sources: Sequence[int] | np.ndarray, targets: Sequence[int] | np.ndarray) -> np.ndarray:
        """状態`sources[i]`から`targets[i]`への遷移が、遷移の列のどこにあるか（無ければ-1。同じ行き先の遷移が2本あれば最初のもの）。"""
        sources, targets = np.asarray(sources, dtype=np.int64), np.asarray(targets, dtype=np.int64)
        start = np.asarray(self.indptr, dtype=np.int64)[sources]
        count = np.asarray(self.indptr, dtype=np.int64)[sources + 1] - start
        positions = range_positions(start, count)
        owner = np.repeat(np.arange(len(sources)), count)
        match = self.target_state[positions] == targets[owner]
        found = np.full(len(sources), -1, dtype=np.int64)
        matched, first = np.unique(owner[match], return_index=True)
        found[matched] = positions[match][first]
        return found

    def reverse_transitions(self) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """`(indptr, source_state, order)`を遷移の向きを反転した形で返す。`order`は後ろ向きの並びの各遷移が、前向きの
        遷移の列のどこか——遷移ごとの値（時間・費用）は`値[order]`で並べ替える。

        前向きの遷移「状態a→状態b、待ちw」を、後ろ向きでは「状態b→状態a、待ちw」として
        並べ替える（待ちは元の進行方向で決まるため値は変えない）。
        """
        if self._reverse is None:
            source = np.repeat(
                np.arange(self.state_count, dtype=SEARCH_INDEX_DTYPE), np.diff(self.indptr)
            )
            order = np.argsort(self.target_state, kind="stable")
            counts = np.bincount(self.target_state, minlength=self.state_count)
            indptr = np.zeros(self.state_count + 1, dtype=SEARCH_INDEX_DTYPE)
            np.cumsum(counts, out=indptr[1:])
            self._reverse = (indptr, source[order], order)
        return self._reverse


class TurnKind(IntEnum):
    """遷移の曲がりの種類。"""

    STRAIGHT = 0
    LEFT = 1
    RIGHT = 2
    UTURN = 3


def build_turn_expanded_structure(
    csr: CsrGraphStructure,
    lazy_graph: LazyRoadGraph,
    start_bearing_deg: np.ndarray,
    end_bearing_deg: np.ndarray,
    edge_rank: np.ndarray,
    spec: TurnCostSpec,
    node_signal_place: np.ndarray,
    node_rank: np.ndarray,
    node_branch_count: np.ndarray,
    on_foot: np.ndarray,
) -> TurnExpandedStructure:
    """`CsrGraphStructure`から、状態＝有向Edgeの遷移構造を組む。

    状態`e`の遷移先は「`e`の終点Nodeから出る有向Edge」で、遷移の数は
    Σ(入次数×出次数)。`e`の始点へ戻る遷移はUターンとして扱う（禁止はしない——袋小路からの
    折り返しに必要なため、罰（`PENALTY_TURNS`）で抑える）。

    曲がりは、入る区間の終点のそばの向き`end_bearing_deg`と出る区間の始点のそばの向き`start_bearing_deg`
    （どちらも区間の番号順）の差で測る。頂点の階級`node_rank`は、そこに集まる区間の一番高い階級（道路網全体で数えたもの）。区間の端から端の向きで測ると、交差点から離れた所のカーブが
    交差点の曲がりに混ざる。曲がりの減速と待ちの表の待ちは、交差点とみなす本数
    （`domain/traffic.py: INTERSECTION_DEGREE_THRESHOLD`）以上の道が集まる点（分かれ道。本数は`node_branch_count`）でだけ
    足す——分かれ道でない点は道のデータの継ぎ目で、道を選ばない。本数は進めない道
    （向こうから来る一方通行）も、部分グラフの外へ出る道も数える。進める道だけで数えると、進めない道のある交差点の
    曲がりが継ぎ目に見え、待ちも案内も消える。

    待ちの表は、信号のある交差点では1つの交差点で1回だけ引く。`node_signal_place`は頂点が入る信号の交差点の番号（入らなければ
    負）。入る区間の始点も同じ信号の交差点の分かれ道なら、同じ交差点の中を進む区間とみなして表を引かない——上下線の分かれた道を
    渡ると、信号の頂点を2つ続けて通る。始点が分かれ道でない（道のデータの継ぎ目。信号の交差点は半径で点を入れるので、継ぎ目も
    入る）なら、そこは交差点ではないので数える。曲がりの減速は、曲がった頂点で数える。

    `on_foot`は状態ごとの、自転車を降りて進む道（押して歩く・担いで運ぶ区分）か。降りて進まない状態から降りて進む状態への遷移に、降りて乗る出来事（`TurnCostSpec.dismount`）の時間を足す。乗り直す所は数えないので、降りて進む道が
    何本に分かれていても1回になる。漕ぎ出しは乗り直す1回で、入る所で止まる曲がりの漕ぎ出しは起きない（降りて歩き出す）ので、
    曲がる所の漕ぎ出しと大きい方を数える。降りて進む道からの遷移（道の中と出る所）は、乗り直しを入る所で数え済みなので漕ぎ出しを数えず、歩いて曲がるので曲がりの
    減速も足さない（信号・一時停止の待ちは歩いていても要るので足す）。

    ターンの費用に要る入力はすべて引数で受け取り、**`None`を受け取らない**。既定を持たせても
    実行時に`None`を許しても、渡し忘れた呼び出しが「待ちの表の升が引かれない」構造を
    黙って作る（例外もログも出ない）。
    """
    state_count = len(lazy_graph.edge_rows)
    edge_from = np.asarray(lazy_graph.edge_from, dtype=np.int64)
    edge_to = np.asarray(lazy_graph.edge_to, dtype=np.int64)
    indptr = np.empty(state_count + 1, dtype=np.int64)
    indptr[0] = 0
    out_start = np.asarray(csr.indptr, dtype=np.int64)
    np.cumsum(out_start[edge_to + 1] - out_start[edge_to], out=indptr[1:])
    total = int(indptr[-1])
    target_state = np.empty(total, dtype=SEARCH_INDEX_DTYPE)
    turn_seconds = np.empty(total, dtype=EDGE_VALUE_DTYPE)
    turn_kickoffs = np.empty(total, dtype=EDGE_VALUE_DTYPE)
    turn_kind = np.empty(total, dtype=np.int8)
    slowing_table, wait_table, kickoffs_table = _turn_tables(spec)
    _expand_turns(
        out_start, np.asarray(csr.indices, dtype=np.int64), np.asarray(csr.entry_edge_index, dtype=np.int64),
        edge_from, edge_to,
        np.asarray(start_bearing_deg, dtype=np.float64), np.asarray(end_bearing_deg, dtype=np.float64),
        np.asarray(edge_rank, dtype=np.int64), np.asarray(node_signal_place, dtype=np.int64),
        np.asarray(node_rank, dtype=np.int64), np.asarray(node_branch_count, dtype=np.int64),
        np.asarray(on_foot, dtype=np.bool_), spec.dismount.expected_seconds, spec.dismount.kickoffs,
        float(spec.straight_max_deg), INTERSECTION_DEGREE_THRESHOLD, MAJOR_CROSSING_MIN_RANK,
        _GROUP_OF_FACTS, _INSIDE, slowing_table, wait_table, kickoffs_table,
        indptr, target_state, turn_seconds, turn_kickoffs, turn_kind,
    )
    return TurnExpandedStructure(
        state_count=state_count, indptr=indptr.astype(SEARCH_INDEX_DTYPE), target_state=target_state,
        turn_seconds=turn_seconds, turn_kickoffs=turn_kickoffs, turn_kind=turn_kind,
        edge_from=lazy_graph.edge_from, edge_to=lazy_graph.edge_to,
        start_bearing_deg=start_bearing_deg, end_bearing_deg=end_bearing_deg,
    )


_turn_deg = register_jitable(turn_deg)
_STRAIGHT, _LEFT, _RIGHT, _UTURN = (int(kind) for kind in (TurnKind.STRAIGHT, TurnKind.LEFT, TurnKind.RIGHT, TurnKind.UTURN))
_KIND_COUNT = len(TurnKind)


@njit(cache=True)
def _expand_turns(
    out_start, out_node, out_state, edge_from, edge_to, start_bearing_deg, end_bearing_deg, edge_rank,
    node_signal_place, node_rank, node_branch_count, on_foot, dismount_seconds, dismount_kickoffs,
    straight_max_deg, branch_threshold, major_rank,
    group_of_facts, inside, slowing_table, wait_table, kickoffs_table,
    indptr, target_state, turn_seconds, turn_kickoffs, turn_kind,
):
    """状態ごとに、終点から出る区間への遷移の行き先・時間・漕ぎ出し・案内する曲がりを1回の走査で書く
    （引数の意味は`build_turn_expanded_structure`）。

    待ちの分け方: 始点へ戻る遷移はUターン、分かれ道でない点を通る遷移は直進、分かれ道では方位差が直進とみなす幅の内なら
    直進、外なら符号で左右（負＝反時計回り＝左折）。案内する曲がりは、待ちの分け方が直進でも、同じ状態からよりまっすぐに
    近い道へ進める遷移（浅いY字で道なりでない方へ入る所）を方位差の符号で左右にする。方位差が決まらない（NaN）遷移は、
    比べがすべて偽になる向きで右へ倒し、よりまっすぐな道の比べでは状態のすべての遷移を道なりとみなす。
    """
    for state in range(len(edge_to)):
        via, before = edge_to[state], edge_from[state]
        first, count, position = out_start[via], out_start[via + 1] - out_start[via], indptr[state]
        branch = node_branch_count[via] >= branch_threshold
        place = node_signal_place[via]
        signal = place >= 0
        large = node_rank[via] >= major_rank
        # 同じ信号の交差点の中を進む遷移: 入る区間の始点も同じ信号の交差点の分かれ道。
        in_place = signal and node_signal_place[before] == place and node_branch_count[before] >= branch_threshold
        straightest = np.inf
        for k in range(count):
            if out_node[first + k] != before:
                gap = abs(_turn_deg(end_bearing_deg[state], start_bearing_deg[out_state[first + k]]))
                straightest = np.nan if np.isnan(gap) or np.isnan(straightest) else min(straightest, gap)
        for k in range(count):
            target = out_state[first + k]
            uturn = out_node[first + k] == before
            delta = _turn_deg(end_bearing_deg[state], start_bearing_deg[target])
            side = _LEFT if delta < 0 else _RIGHT
            if uturn:
                kind = _UTURN
            elif not branch or abs(delta) <= straight_max_deg:
                kind = _STRAIGHT
            else:
                kind = side
            below = branch and not uturn and node_rank[via] > edge_rank[state]
            group = inside if in_place else group_of_facts[int(signal), int(large), int(below)]
            code = kind + _KIND_COUNT * group
            seconds, kickoffs = slowing_table[code] + wait_table[code], kickoffs_table[code]
            if on_foot[state]:
                seconds, kickoffs = wait_table[code], 0.0
            elif on_foot[target]:
                seconds += dismount_seconds
                kickoffs = max(kickoffs, dismount_kickoffs)
            target_state[position + k] = target
            turn_seconds[position + k] = seconds
            turn_kickoffs[position + k] = kickoffs
            turn_kind[position + k] = side if branch and kind == _STRAIGHT and abs(delta) > straightest else kind


#: 実際に時間を失う出来事ではなく、選ばせないための罰の曲がり。秒は探索の重みにだけ足し、予想の所要時間には入れない
#: （Uターンは、禁じると行き止まりから出られないので、罰で行き止まりのほかでは選ばせない）。
PENALTY_TURNS = frozenset({TurnKind.UTURN})


def _turn_events(spec: TurnCostSpec) -> tuple[StopEvent, ...]:
    """曲がり方ごとの、曲がりの減速の層の出来事（`TurnKind`の順。直進は出来事が無く、Uターンは罰）。"""
    return (NO_EVENT, spec.slow_left, spec.slow_right, spec.uturn)


def _penalty_table(spec: TurnCostSpec) -> np.ndarray:
    """曲がり方（`TurnKind`の値）を添字にした、罰の秒（罰の曲がりでなければ0）。"""
    return np.array([event.expected_seconds if kind in PENALTY_TURNS else 0.0
                     for kind, event in zip(TurnKind, _turn_events(spec), strict=True)], dtype=EDGE_VALUE_DTYPE)


#: 待ちの表の鍵（`domain/stop_events.py`の宣言の順）。表の添字は（信号, 大きさ, 立場）の組の並びの位置で、組の数の次の位置
#: `_INSIDE`は、表を引かない「同じ信号の交差点の中」。
_SIGNAL_KEYS = tuple(SIGNALS)
_SIZE_KEYS = tuple(SIZES)
_STANDING_KEYS = tuple(STANDINGS)
_GROUPS = tuple(product(_SIGNAL_KEYS, _SIZE_KEYS, _STANDING_KEYS))
#: 組の添字を（信号, 大きさ, 立場）の位置から出す形（`product`と同じく、後ろの鍵ほど速く回る並び）。
_GROUP_SHAPE = (len(_SIGNAL_KEYS), len(_SIZE_KEYS), len(_STANDING_KEYS))
_INSIDE = len(_GROUPS)
#: （信号があるか, 大きな交差点か, 上位の道を渡る・入るか）の真偽を添字にした、組の添字。
_GROUP_OF_FACTS = np.array([[[np.ravel_multi_index(
    (_SIGNAL_KEYS.index("signal" if signal else "unsignalized"), _SIZE_KEYS.index("large" if large else "small"),
     _STANDING_KEYS.index("yield" if below else "priority")), _GROUP_SHAPE)
    for below in (False, True)] for large in (False, True)] for signal in (False, True)], dtype=np.int64)


def _turn_tables(spec: TurnCostSpec) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """曲がり方（`TurnKind`の値）＋ 4 × 事実の組（`_GROUPS`の位置）を添字にした、曲がりの減速の時間（秒。罰の曲がりの罰は
    入れない）・待ちの表の升の時間（秒）・漕ぎ出しの回数の表。遷移の時間は減速と待ちの和で、漕ぎ出しは同じ所で1回しか起きないので
    大きい方だけを数える。Uターンと同じ交差点の中は、待ちの表を引かない。"""
    penalties = _penalty_table(spec)
    slowings, waits, kickoffs = [], [], []
    for group in (*_GROUPS, None):
        for kind, slowing in zip(TurnKind, _turn_events(spec), strict=True):
            wait = (NO_EVENT if group is None or kind.name.lower() not in MOVEMENTS
                    else spec.waits[(*group, kind.name.lower())])
            slowings.append(slowing.expected_seconds - float(penalties[kind]))
            waits.append(wait.expected_seconds)
            kickoffs.append(max(slowing.kickoffs, wait.kickoffs))
    return (np.array(slowings, dtype=EDGE_VALUE_DTYPE), np.array(waits, dtype=EDGE_VALUE_DTYPE),
            np.array(kickoffs, dtype=EDGE_VALUE_DTYPE))


def turn_search_seconds(structure: TurnExpandedStructure, spec: TurnCostSpec) -> np.ndarray:
    """遷移ごとの探索の重み（秒、`structure`の遷移の並び）: 時間に、罰の曲がり（`PENALTY_TURNS`。曲がりの種類
    `TurnExpandedStructure.turn_kind`で見分ける）の罰を足したもの。所要時間だけで選ぶ経路はこれを遷移の費用にし、費用で選ぶ経路は
    これに漕ぎ出しの代償を足す（`domain/ledger_costs.py: LedgerCosts.transition_costs`）。探索ごとに組み、構造には持たない。"""
    return structure.turn_seconds + _penalty_table(spec)[structure.turn_kind]


def turn_penalties_along(structure: TurnExpandedStructure, entries: Sequence[int | None], spec: TurnCostSpec) -> list[float]:
    """経路に沿った遷移ごとの罰の秒（`entries`は`TurnExpandedStructure.entries_along`。遷移が無ければ0）。"""
    penalties = _penalty_table(spec)
    return [0.0 if entry is None else float(penalties[structure.turn_kind[entry]]) for entry in entries]


@dataclass(frozen=True)
class PathTurn:
    """経路の中の、案内する曲がり。`index`は曲がった先の区間の、経路の中の位置（`path[index]`へ入るところで曲がる）。"""

    index: int
    kind: TurnKind


def turns_along(structure: TurnExpandedStructure, entries: Sequence[int | None]) -> list[PathTurn]:
    """経路の案内する曲がり（左折・右折・Uターン。`turn_kind`が直進でない遷移）を、経路の順に。
    `entries`は経路の遷移の位置（`TurnExpandedStructure.entries_along`）。"""
    turns: list[PathTurn] = []
    for index, entry in enumerate(entries, start=1):
        if entry is None:
            continue
        kind = TurnKind(int(structure.turn_kind[entry]))
        if kind != TurnKind.STRAIGHT:
            turns.append(PathTurn(index=index, kind=kind))
    return turns


def other_roads_at_turns(structure: TurnExpandedStructure, path: Sequence[int], turns: Sequence[PathTurn]) -> list[list[float]]:
    """曲がる所ごとの、交差点に集まる道のうち経路が入る道と出る道でないものの、交差点から離れる向き（真北から時計回りの度。
    0以上360未満の昇順）。`path`は経路の区間の番号、`turns`はその経路の`turns_along`。

    道は交差点の隣のノードで1本に数える（両向きに進める道は向きごとに区間を持つ）。向こうから来る一方通行のように
    交差点から進めない道も数える——画面はこれを交差点の絵に描き、利用者が入らない道と見比べて入る道を選べるようにする。
    部分グラフの外の道は数えない。
    """
    if not turns:
        return []
    edge_from, edge_to = structure.edge_from, structure.edge_to
    nodes = [int(edge_to[path[turn.index - 1]]) for turn in turns]
    leaving_edges = np.flatnonzero(np.isin(edge_from, nodes))
    arriving_edges = np.flatnonzero(np.isin(edge_to, nodes))
    roads = []
    for turn, node in zip(turns, nodes):
        on_route = {int(edge_from[path[turn.index - 1]]), int(edge_to[path[turn.index]])}
        away: dict[int, float] = {}
        for edge in leaving_edges[edge_from[leaving_edges] == node].tolist():
            away.setdefault(int(edge_to[edge]), float(structure.start_bearing_deg[edge]) % 360.0)
        for edge in arriving_edges[edge_to[arriving_edges] == node].tolist():
            away.setdefault(int(edge_from[edge]), (float(structure.end_bearing_deg[edge]) + 180.0) % 360.0)
        roads.append(sorted(bearing for neighbor, bearing in away.items() if neighbor not in on_route))
    return roads
