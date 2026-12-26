"""途中の点を結ぶ道（`domain/shortcut_table.py: PointLinks`）を並べて、目標の長さの経路を組む。

最後に置いた点からの前半と、終点からさかのぼる後半を、道のりの刻みごと・最後の道ごとに一番軽い1本だけ残して延ばし（`grown_half`）、
真ん中にかかる道で両方をつないで（`joined_halves`）、軽い順に取り出す（`LoopQueue`）。残す1本ずつの置き場を「席」と呼ぶ。

延ばすたびに、終わりの遠回りの決まり（`domain/route_rules.py: DetourCheck`）を途中の点からの費用だけで確かめ、破る道には席を渡さない。
見落としはあるが、破らない道を破ると言うことは無いように確かめるので、正確な確かめは取り出した側が行う。そこで遠回りと分かった席は
`LoopQueue.reject`で印が付き、次に軽い道を入れ直す。
"""
import heapq
import math
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from typing import NamedTuple

import numpy as np
from numba import njit

from app.domain.route_rules import SAME_HEIGHT_M, Bypass, RouteRules
from app.domain.route_search import LengthBand
from app.domain.routing import Transitions, empty_heap, heap_pop, heap_push, turn_between
from app.domain.search_graph import range_members, range_positions, row_starts
from app.domain.shortcut_table import REACH_BLOCK_SHIFT, PointLinks

#: 1つの経路を作る道の数と、その区間の数の上限（作業の場所の大きさ。1つの道は途中の点の間隔だけ進む）。
_MAX_LINKS, _MAX_EDGES = 4000, 40000
#: 前半と後半の道のりの刻み（目標の長さに対する割合）。
_SLOT_RATIO = 1 / 80
#: 費用の単精度の端数で、遠回りの見込みを落とさないための余裕（秒）。
_COST_SLACK = 0.01
#: 前半1本につき比べる、つなぐ相手の数。
_PARTNERS = 3
#: 升目を取る点の間隔（升目の幅に対する割合）。
_CELL_STEP = 0.75
#: 断った候補のうち、似た道を取り出さないために覚える数と、似ているとみなす重なり。
_REMEMBERED, _SAME_RATIO = 56, 0.9
#: 覚える抜け道の数の上限。
_BYPASSES = 4096
#: 席の印: 使える・遠回りの席（入れ直す）・入れ直す道が無い。
_OPEN, _REJECTED, _EMPTY = 0, 1, 2


class LinkNetwork(NamedTuple):
    """道の並びの費用と遠回りを、区間を1つずつたどらずに求めるための表。費用の行は、0が離れるレグ・1が着くレグの重み。"""

    turn_start: np.ndarray
    turn_to: np.ndarray
    turn_cost: np.ndarray
    links: PointLinks
    # `links.edges`に沿った、費用（道の中の曲がりを含む）と長さの、先頭からの和。
    cost_sums: np.ndarray
    length_sums: np.ndarray
    # 遠回りを見る区間の長さと、替えて減らせる割合の上限。
    window_m: float
    limit: float


def link_network(
    links: PointLinks, transitions: Transitions, outbound_cost: np.ndarray, inbound_cost: np.ndarray, length_m: np.ndarray, window_m: float,
    limit: float,
) -> LinkNetwork:
    edges = links.edges
    turn_in = np.concatenate([[0.0], transitions.costs_along(edges)])
    turn_in[links.offsets[:-1]] = 0.0

    def sums(values: np.ndarray) -> np.ndarray:
        return np.concatenate([[0.0], np.cumsum(values, dtype=np.float64)])

    return LinkNetwork(
        transitions.indptr, transitions.target, transitions.cost, links, np.stack([sums(outbound_cost[edges] + turn_in), sums(inbound_cost[edges] + turn_in)]),
        sums(length_m[edges]), float(window_m), float(limit))


def onward_links(links: PointLinks, transitions: Transitions, ends_at: int) -> Transitions:
    """道から次の道への遷移。来た点へはすぐ戻らず、出発の点（0番）と終点`ends_at`（点の番号）は通り抜けない。"""
    start = np.searchsorted(links.start_point, np.arange(len(links.reach.leaving_start)))
    counts = start[links.end_point + 1] - start[links.end_point]
    before, after = range_members(start[links.end_point], counts)
    ends = np.stack([links.edges[links.offsets[before + 1] - 1], links.edges[links.offsets[after]]], axis=1)
    cost = transitions.costs_along(ends.ravel())[::2]
    through = links.end_point[before]
    kept = np.isfinite(cost) & (links.end_point[after] != links.start_point[before]) & (through != 0) & (through != ends_at)
    return Transitions.of(
        row_starts(before[kept], len(counts)), after[kept], cost[kept])


# --- 遠回りの確かめ ---


class _Scratch(NamedTuple):
    """道の並びを区間に開いて確かめる作業の場所。1つを同時に2つのスレッドから使わない。"""

    # 道ごとの、始まりの区間の位置（最後は区間の数）と、前の道から曲がる費用。
    heads: np.ndarray
    turn: np.ndarray
    # 区間ごとの、番号と、2つの重みの費用（曲がる分を含む）・長さの先頭からの和。
    edge: np.ndarray
    cost: np.ndarray
    at_m: np.ndarray
    # (点, 道)ごとの、点から道の途中までを替えて得をする費用の、`Half`のレグの重みでの上限（道の始まりからの分。まだなら0）。
    gain: np.ndarray


def _scratch(network: LinkNetwork) -> _Scratch:
    return _Scratch(np.zeros(_MAX_LINKS + 1, dtype=np.int64), np.zeros(_MAX_LINKS + 1), np.zeros(_MAX_EDGES, dtype=np.int32),
                    np.zeros((2, _MAX_EDGES + 1)), np.zeros(_MAX_EDGES + 1),
                    np.zeros((len(network.links.reach.leaving_start) - 1, len(network.links.start_point)), dtype=np.float32))


class _Opened(NamedTuple):
    """`_Scratch`へ開いた並び。遠回りを見る区間は、`lowest`番目より後ろの区間から始まり、`middle`番目より手前から始まれば離れるレグ（0）、
    後ろから始まれば着くレグ（1）の重みで測る。"""

    links: int
    edges: int
    lowest: int
    middle: int
    # レグごとの、替えて減る分がこれに届かなければ、どの区間も遠回りにならない費用（測る区間が無ければ無限大）。
    need: tuple[float, float]


@njit(cache=True, nogil=True)
def _turn(network: LinkNetwork, state: int, then: int) -> float:
    return turn_between(network.turn_start, network.turn_to, network.turn_cost, state, then)


@njit(cache=True, nogil=True)
def _starts(opened: _Opened, leg: int) -> tuple[int, int]:
    """`leg`の重みで測る区間の、始まりの範囲。"""
    return (opened.lowest, opened.middle) if leg == 0 else (max(opened.lowest, opened.middle), opened.edges)


@njit(cache=True, nogil=True)
def _opened(network: LinkNetwork, run: np.ndarray, lowest: int, joint: int, scratch: _Scratch) -> _Opened:
    """並び`run`を開く。`lowest`番目の道から後ろで始まる区間を見て、`joint`番目より前の道から始まるものは離れるレグの重みで測る。"""
    offsets, heads, turn, edge, at_m = network.links.offsets, scratch.heads, scratch.turn, scratch.edge, scratch.at_m
    count = 0
    for i in range(len(run)):
        first, stop = offsets[run[i]], offsets[run[i] + 1]
        heads[i], begin_m = count, at_m[count]
        turn[i] = _turn(network, edge[count - 1], network.links.edges[first]) if count > 0 else 0.0
        for k in range(first, stop):
            edge[count] = network.links.edges[k]
            at_m[count + 1] = begin_m + network.length_sums[k + 1] - network.length_sums[first]
            count += 1
    heads[len(run)] = count
    opened = _Opened(len(run), count, heads[lowest], heads[joint], (np.inf, np.inf))
    need = [np.inf, np.inf]
    for leg in range(2):
        begin, end = _starts(opened, leg)
        if begin >= end or at_m[begin] + network.window_m > at_m[count]:
            continue
        cost, sums = scratch.cost[leg], network.cost_sums[leg]
        for i in range(len(run)):
            first = offsets[run[i]]
            entered = cost[heads[i]] + turn[i] - sums[first]
            for k in range(heads[i], heads[i + 1]):
                cost[k + 1] = entered + sums[first + k - heads[i] + 1]
        # どの区間も、一番軽い区間より軽くない。
        ending, lightest = begin, np.inf
        for start in range(begin, end):
            if at_m[start] + network.window_m > at_m[count]:
                break
            while at_m[ending] < at_m[start] + network.window_m:
                ending += 1
            lightest = min(lightest, cost[ending] - cost[start])
        need[leg] = network.limit * lightest - _COST_SLACK
    return _Opened(len(run), count, opened.lowest, opened.middle, (need[0], need[1]))


@njit(cache=True, nogil=True)
def _window_over(network: LinkNetwork, opened: _Opened, scratch: _Scratch, leg: int, begin: int, stop: int, gain: float) -> tuple[int, int]:
    """`begin`〜`stop`番目の手前の区間を替えて、`leg`の重みで`gain`減るとき、遠回りになる区間の始まりと終わり。無ければ-1。

    区間の取り方は`domain/route_rules.py: DetourCheck`と同じにする。違うと、そこで遠回りでない道まで落とす。"""
    if not gain >= opened.need[leg]:
        return -1, -1
    cost, at_m, (lowest, highest) = scratch.cost[leg], scratch.at_m[:opened.edges + 1], _starts(opened, leg)
    for start in range(min(begin, highest - 1), lowest - 1, -1):
        until_m = at_m[start] + network.window_m
        if until_m <= at_m[stop - 1]:
            break
        if until_m <= at_m[-1]:
            ending = np.searchsorted(at_m, until_m)
            if gain >= network.limit * (cost[ending] - cost[start]):
                return start, ending
    return -1, -1


@njit(cache=True, nogil=True)
def _replaced(
    network: LinkNetwork, opened: _Opened, scratch: _Scratch, begin: int, stop: int, first: int, last: int, outbound: float, inbound: float,
) -> tuple[int, int]:
    """`begin`〜`stop`番目の手前の区間を、区間`first`で始まり`last`で終わる道（`first`が-1なら、走らない）に替えると遠回りになる区間の
    始まりと終わり。無ければ-1。`outbound`・`inbound`は替える道の、両端の曲がりを除いた、2つの重みの費用。"""
    before, after = scratch.edge[begin - 1], scratch.edge[stop]
    turning = _turn(network, before, after) if first < 0 else _turn(network, before, first) + _turn(network, last, after)
    saved = _turn(network, scratch.edge[stop - 1], after) - turning
    for leg in range(2):
        own = scratch.cost[leg, stop] - scratch.cost[leg, begin]
        start, ending = _window_over(network, opened, scratch, leg, begin, stop, own + saved - (outbound if leg == 0 else inbound))
        if start >= 0:
            return start, ending
    return -1, -1


@njit(cache=True, nogil=True)
def _detour_between_points(network: LinkNetwork, run: np.ndarray, opened: _Opened, scratch: _Scratch) -> tuple[int, int]:
    """開いた並び`run`の、途中の点から途中の点までを替えると遠回りになる区間の始まりと終わり。無ければ-1。"""
    heads, edge, at_m, pairs = scratch.heads, scratch.edge, scratch.at_m, network.links.pairs
    for i in range(1, opened.links):
        begin = heads[i]
        for k in range(i, opened.links - 1):
            stop = heads[k + 1]
            if at_m[stop - 1] >= at_m[begin] + network.window_m:
                break
            start, end = network.links.start_point[run[i]], network.links.end_point[run[k]]
            first, last = pairs.first[start, end], pairs.last[start, end]
            if start == end:
                found = _replaced(network, opened, scratch, begin, stop, -1, -1, 0.0, 0.0)
            elif first < 0 or (k == i and first == edge[begin] and last == edge[stop - 1]):
                continue
            else:
                found = _replaced(network, opened, scratch, begin, stop, first, last, pairs.cost[0, start, end], pairs.cost[1, start, end])
            if found[0] >= 0:
                return found
    return -1, -1


@njit(cache=True, nogil=True)
def _detour_from_point(network: LinkNetwork, run: np.ndarray, opened: _Opened, leg: int, scratch: _Scratch) -> bool:
    """`leg`の重みだけで測る、開いた並び`run`の、途中の点から道の途中までを替えると遠回りになる区間があるか。"""
    heads, edge, cost, at_m, need, reach = scratch.heads, scratch.edge, scratch.cost[leg], scratch.at_m, opened.need[leg], network.links.reach
    for last in range(opened.links - 1, 0, -1):
        for i in range(1, last + 1):
            begin = heads[i]
            if cost[heads[last + 1]] - cost[begin] < need:
                break
            if at_m[heads[last]] >= at_m[begin] + network.window_m:
                continue
            point = network.links.start_point[run[i]]
            if scratch.gain[point, run[last]] == 0:
                scratch.gain[point, run[last]] = _most_gain(network, leg, point, run[last])
            if cost[heads[last]] + scratch.turn[last] - cost[begin] + scratch.gain[point, run[last]] < need:
                continue
            for stop in range(heads[last] + 1, heads[last + 1] + 1):
                if at_m[stop - 1] >= at_m[begin] + network.window_m:
                    break
                row, column = _reach_at(network, point, edge[stop - 1])
                own = cost[stop] - cost[begin]
                least = max(need, network.limit * own)
                if row < 0 or own - reach.cost[leg, row, column] < least or reach.cost[0, row, column] == np.inf:
                    continue
                gain = (own - reach.cost[leg, row, column]
                        - _turn(network, edge[begin - 1], reach.leaving[reach.leaving_start[point] + reach.first[row, column]]))
                if gain >= least and _window_over(network, opened, scratch, leg, begin, stop, gain)[0] >= 0:
                    return True
    return False


@njit(cache=True, nogil=True)
def _reach_at(network: LinkNetwork, point: int, edge: int) -> tuple[int, int]:
    """途中の点から区間までの費用の、表の中の位置（行が-1なら届いていない）。"""
    order = network.links.reach.order[edge]
    return network.links.reach.block[point, order >> REACH_BLOCK_SHIFT], order & ((1 << REACH_BLOCK_SHIFT) - 1)


@njit(cache=True, nogil=True)
def _most_gain(network: LinkNetwork, leg: int, point: int, link: int) -> float:
    """道`link`の始まりからどこかの区間までの費用から、`point`からその区間までの一番軽い費用を引いた、最大の値。"""
    first, most = network.links.offsets[link], -np.inf
    for k in range(first, network.links.offsets[link + 1]):
        row, column = _reach_at(network, point, network.links.edges[k])
        if row >= 0 and network.links.reach.cost[0, row, column] < np.inf:
            most = max(most, network.cost_sums[leg, k + 1] - network.cost_sums[leg, first] - network.links.reach.cost[leg, row, column])
    return most


# --- 前半と後半を延ばす ---


class Half(NamedTuple):
    """前半か後半の席。`刻み×道の数＋道`番の席は、最後に走る（後半は最初に走る）道と、そこまでの道のりの刻みが決まっている。"""

    front: bool
    cost: np.ndarray
    length_m: np.ndarray
    # 1つ手前（後半は1つ先）の席。無ければ-1。
    previous: np.ndarray
    # 席の印（`_OPEN`等）と、入れ直した道を選んだときの費用（まだなら0）。
    mark: np.ndarray
    refilled: np.ndarray
    # 道から、延ばす先の道（`onward_*`）と、延ばす元の道（`back_*`）への遷移。
    onward_start: np.ndarray
    onward_to: np.ndarray
    onward_turn: np.ndarray
    back_start: np.ndarray
    back_to: np.ndarray
    back_turn: np.ndarray
    # 道ごとの、費用・長さ・延ばして着く点・そこから始めるときの費用（始められなければ無限大）。
    link_cost: np.ndarray
    link_m: np.ndarray
    reaches: np.ndarray
    entry_cost: np.ndarray
    slot_m: float
    # この長さを超えた席からは延ばさない。
    stop_m: float
    scratch: _Scratch


def grown_half(network: LinkNetwork, onward: Transitions, entry_cost: np.ndarray, target_m: float, longest_m: float, *, front: bool) -> Half:
    """席を埋めた前半（`front`）か後半。`onward`は`onward_links`、`entry_cost`は道ごとの、その道から始めるときに足す費用。"""
    leg = 0 if front else 1
    first, stop = network.links.offsets[:-1], network.links.offsets[1:]
    link_m = network.length_sums[stop] - network.length_sums[first]
    slot_m, stop_m = target_m * _SLOT_RATIO, longest_m / 2
    seats = (int((stop_m + link_m.max(initial=0.0)) // slot_m) + 1) * len(first)
    ahead, behind = (onward, onward.reversed) if front else (onward.reversed, onward)
    half = Half(
        front, np.full(seats, np.inf, dtype=np.float32), np.zeros(seats, dtype=np.float32), np.full(seats, -1, dtype=np.int32),
        np.zeros(seats, dtype=np.uint8), np.zeros(seats), ahead.indptr, ahead.target, ahead.cost, behind.indptr,
        behind.target, behind.cost, network.cost_sums[leg, stop] - network.cost_sums[leg, first], link_m,
        network.links.end_point if front else network.links.start_point, entry_cost, slot_m, stop_m, _scratch(network))
    _grow(network, half)
    return half


@njit(cache=True, nogil=True)
def _grow(network: LinkNetwork, half: Half) -> None:
    count = len(half.link_m)
    for link in range(count):
        seat = int(half.link_m[link] // half.slot_m) * count + link
        if half.entry_cost[link] < np.inf:
            half.cost[seat], half.length_m[seat] = half.entry_cost[link] + half.link_cost[link], half.link_m[link]
    run = np.empty(_MAX_LINKS, dtype=np.int64)
    # 道の並びの指紋→遠回りか。同じ並びは、違う席から何度も来る。
    judged = {np.uint64(0): False}
    for slot in range(len(half.cost) // count):
        heap = [(half.cost[seat], seat) for seat in range(slot * count, (slot + 1) * count) if half.cost[seat] < np.inf]
        heapq.heapify(heap)
        while len(heap):
            spent, seat = heapq.heappop(heap)
            if spent > half.cost[seat] or half.length_m[seat] > half.stop_m:
                continue
            link = seat % count
            for k in range(half.onward_start[link], half.onward_start[link + 1]):
                following = half.onward_to[k]
                cost = np.float32(spent + half.onward_turn[k] + half.link_cost[following])
                length_m = half.length_m[seat] + half.link_m[following]
                into = int(length_m // half.slot_m) * count + following
                if cost >= half.cost[into] or _passes_again(half, seat, following):
                    continue
                size = _ending_run(half, seat, following, network.window_m, run)
                sign = np.uint64(1469598103934665603)
                for step in range(size):
                    sign = (sign ^ np.uint64(run[step] + 1)) * np.uint64(1099511628211)
                    sign ^= sign >> np.uint64(29)
                if sign not in judged:
                    judged[sign] = _ending_is_detour(network, half, run[:size])
                if judged[sign]:
                    continue
                half.cost[into], half.length_m[into], half.previous[into] = cost, length_m, seat
                if into // count == slot:
                    heapq.heappush(heap, (cost, into))


@njit(cache=True, nogil=True)
def _passes_again(half: Half, seat: int, following: int) -> bool:
    """`seat`までの並びが、`following`の着く点をもう通っているか。"""
    while seat >= 0:
        if half.reaches[seat % len(half.link_m)] == half.reaches[following]:
            return True
        seat = half.previous[seat]
    return False


@njit(cache=True, nogil=True)
def _ending_run(half: Half, seat: int, following: int, window_m: float, run: np.ndarray) -> int:
    """`seat`へ`following`を足した並びの端の、遠回りを見る区間に掛かる道を、走る順に`run`へ書き、その数を返す。"""
    run[0], size, along_m = following, 1, half.link_m[following] if half.front else 0.0
    while seat >= 0 and size < _MAX_LINKS and (size == 1 or along_m < window_m):
        run[size] = seat % len(half.link_m)
        along_m += half.link_m[run[size]] if half.front or size > 1 else 0.0
        size += 1
        seat = half.previous[seat]
    if half.front:
        run[:size] = run[:size][::-1].copy()
    return size


@njit(cache=True, nogil=True)
def _ending_is_detour(network: LinkNetwork, half: Half, run: np.ndarray) -> bool:
    """延ばした端が遠回りか。後半の最初の道は、真ん中より手前にかかると離れるレグの重みで測るので、そこから始まる区間は見ない。"""
    leg, scratch = 0 if half.front else 1, half.scratch
    opened = _opened(network, run, leg, len(run) if half.front else 0, scratch)
    return opened.need[leg] < np.inf and (
        _detour_between_points(network, run, opened, scratch)[0] >= 0 or _detour_from_point(network, run, opened, leg, scratch))


# --- 席を入れ直す ---


@njit(cache=True, nogil=True)
def _refill(network: LinkNetwork, half: Half, seat: int, run: np.ndarray) -> bool:
    """`seat`へ、今より重い中で一番軽い、1つ手前の道が違って遠回りでない並びを入れる。無ければ偽。

    手前の席が入れ直されると、選んだときの費用と入れたあとの費用が違う。次に選ぶときは、選んだときの費用より重いものだけを見る——入れた
    あとの費用と比べると、前に断った並びへ戻ることがあり、入れ直しが終わらない。"""
    count = len(half.link_m)
    slot, link = seat // count, seat % count
    now = half.previous[seat] % count if half.previous[seat] >= 0 else -1
    lowest = max(int((slot * half.slot_m - half.link_m[link]) // half.slot_m), 0)
    passed = half.refilled[seat] if half.refilled[seat] > 0 else float(half.cost[seat])
    waiting = [(np.inf, np.int64(-1), 0.0) for _ in range(0)]
    for k in range(half.back_start[link], half.back_start[link + 1]):
        for before in range(lowest * count + half.back_to[k], min((lowest + 2) * count, len(half.cost)), count):
            cost = half.cost[before] + half.back_turn[k] + half.link_cost[link]
            if (half.back_to[k] != now and passed < cost < np.inf and half.length_m[before] <= half.stop_m
                    and int((half.length_m[before] + half.link_m[link]) // half.slot_m) == slot):
                waiting.append((cost, np.int64(before), float(half.back_turn[k])))
    heapq.heapify(waiting)
    while len(waiting):
        chosen_at, taken, turn = heapq.heappop(waiting)
        # 手前の席も入れ直されていることがあるので、費用は並びをたどって求め直す。
        cost, length_m = _measured(half, int(taken))
        if cost == np.inf or _passes_again(half, int(taken), link):
            continue
        size = _ending_run(half, int(taken), link, network.window_m, run)
        if _ending_is_detour(network, half, run[:size]):
            continue
        half.previous[seat], half.mark[seat], half.refilled[seat] = taken, _OPEN, chosen_at
        half.cost[seat], half.length_m[seat] = cost + turn + half.link_cost[link], length_m + half.link_m[link]
        return True
    return False


@njit(cache=True, nogil=True)
def _measured(half: Half, seat: int) -> tuple[float, float]:
    """`seat`までの並びの費用と長さ。印の付いた席を通るなら無限大。"""
    cost, length_m, count = 0.0, 0.0, len(half.link_m)
    while seat >= 0:
        link, before = seat % count, half.previous[seat]
        if half.mark[seat] != _OPEN:
            return np.inf, 0.0
        cost += half.link_cost[link] + (half.entry_cost[link] if before < 0 else turn_between(
            half.back_start, half.back_to, half.back_turn, link, before % count))
        length_m += half.link_m[link]
        seat = before
    return cost, length_m


@njit(cache=True, nogil=True)
def _mended(network: LinkNetwork, half: Half, seat: int, seats: np.ndarray, run: np.ndarray) -> int:
    """`seat`から手前へたどった席を`seats`へ書き、その数を返す。印の席は入れ直し、入れ直せなければ1つ先の席を入れ直す（どれもだめなら0）。"""
    size = 0
    while seat >= 0:
        while half.mark[seat] != _OPEN:
            if half.mark[seat] == _REJECTED and _refill(network, half, seat, run):
                break
            half.mark[seat] = _EMPTY
            if size == 0:
                return 0
            size -= 1
            seat = seats[size]
            half.mark[seat] = max(half.mark[seat], _REJECTED)
        seats[size] = seat
        size += 1
        seat = half.previous[seat]
    return size


# --- つないで取り出す ---


class Joins(NamedTuple):
    """前半の席と後半の席の組。両方とも、真ん中にかかる同じ道の席。"""

    front: np.ndarray
    back: np.ndarray
    # 1mあたりの費用と全長。
    key: np.ndarray
    length_m: np.ndarray


@njit(cache=True, nogil=True)
def joined_halves(front: Half, back: Half, before_m: float, shortest_m: float, longest_m: float) -> Joins:
    """全長が範囲に入る組を、前半の席ごとに軽いほうから`_PARTNERS`個まで。`before_m`は前半の手前に付く道の長さで、全長に入る（その費用は
    前半の始まりの費用に入れておく）。"""
    count = len(front.link_m)
    reached = np.count_nonzero(np.isfinite(front.cost))
    fronts, backs = np.empty(reached * _PARTNERS, dtype=np.int32), np.empty(reached * _PARTNERS, dtype=np.int32)
    keys, lengths = np.empty(reached * _PARTNERS, dtype=np.float32), np.empty(reached * _PARTNERS, dtype=np.float32)
    found = 0
    for seat in range(len(front.cost)):
        if front.cost[seat] == np.inf:
            continue
        link, first = seat % count, found
        for other in range(link, len(back.cost), count):
            length_m = before_m + front.length_m[seat] + back.length_m[other] - front.link_m[link]
            ahead_m = front.length_m[seat] - back.length_m[other]
            if (back.cost[other] == np.inf or not shortest_m <= length_m <= longest_m
                    or not -front.link_m[link] < ahead_m <= front.link_m[link]):
                continue
            key = (front.cost[seat] + back.cost[other] - back.link_cost[link]) / length_m
            at = found
            if found - first == _PARTNERS:
                at -= 1
                if key >= keys[at]:
                    continue
            else:
                found += 1
            while at > first and keys[at - 1] > key:
                backs[at], keys[at], lengths[at] = backs[at - 1], keys[at - 1], lengths[at - 1]
                at -= 1
            backs[at], keys[at], lengths[at] = other, key, length_m
        fronts[first:found] = seat
    return Joins(fronts[:found].copy(), backs[:found].copy(), keys[:found].copy(), lengths[:found].copy())


class LinkCells(NamedTuple):
    """道ごとの、通る升目（道に沿って等間隔に取った点の入る升目の番号）。"""

    start: np.ndarray
    cell: np.ndarray
    step_m: float


def link_cells(
    links: PointLinks, used: np.ndarray, x: np.ndarray, y: np.ndarray, elevations_m: np.ndarray, counts: np.ndarray, cell_m: float,
) -> LinkCells:
    """道の通る、幅`cell_m`・高さ`SAME_HEIGHT_M`の升目。`used`は`links`の道に出てくる区間（番号の昇順）で、`x`・`y`・`elevations_m`（m。高さが
    無ければNaN）はその形の点を区間の順に並べたもの、`counts`は区間ごとの点の数。"""
    owner = np.repeat(np.arange(len(used)), counts)
    # 区間の終わりから次の区間の始まりまでは、走らないので長さに入れない。
    along_m = np.concatenate([[0.0], np.cumsum(np.hypot(np.diff(x), np.diff(y)) * (np.diff(owner) == 0))])
    step_m = cell_m * _CELL_STEP
    at_m = np.arange(step_m / 2, along_m[-1], step_m)
    column, row = (np.floor((np.interp(at_m, along_m, values) - values.min()) / cell_m).astype(np.int64) for values in (x, y))
    level = np.floor(np.nan_to_num(np.interp(at_m, along_m, elevations_m)) / SAME_HEIGHT_M).astype(np.int64)
    level -= level.min(initial=0)
    _, cell = np.unique((column * (int(row.max(initial=0)) + 1) + row) * (int(level.max(initial=0)) + 1) + level, return_inverse=True)
    start = row_starts(owner[np.searchsorted(along_m, at_m, side="right") - 1], len(used))
    edge = np.searchsorted(used, links.edges)
    passed = start[edge + 1] - start[edge]
    return LinkCells(np.concatenate([[0], np.cumsum(passed)])[links.offsets], cell[range_positions(start[edge], passed)].astype(np.int32), step_m)


class _Visits(NamedTuple):
    """升目ごとの、最後に通った並びの番号と、そこまでに通った升目の数。覚えた候補ごとの、通る升目か。"""

    tick: np.ndarray
    when: np.ndarray
    taken: np.ndarray


class _Bypasses(NamedTuple):
    """覚えた抜け道。両端を順に通る経路は、どれも同じ抜け道に替えられる。"""

    edge_from: np.ndarray
    edge_to: np.ndarray
    # Nodeから始まる抜け道の番号（無ければ-1）と、同じNodeから始まる次の抜け道。
    head: np.ndarray
    after: np.ndarray
    # 抜け道の、終わりのNode・最初の区間・最後の区間と、2つの重みの費用。
    ends: np.ndarray
    cost: np.ndarray
    # Nodeごとの、最後に着いた並びの番号と、いま見ている所から先で最初に着くのが、その並びの何番目の区間のあとか。
    tick: np.ndarray
    place: np.ndarray


@dataclass(frozen=True)
class LoopCandidate:
    """取り出した組: 1mあたりの費用と、走る順の区間・離れるレグで走る区間の数。"""

    key: float
    edges: np.ndarray
    joint_edge: int
    # 走る順の、道と席・前半の道の数・組の番号。
    links: np.ndarray
    seats: np.ndarray
    joint: int
    pair: int


class LoopQueue:
    """組を、1mあたりの費用の軽い順に取り出す列。

    `new_ground`なら、費用を全長から一度離れて戻って走る長さを引いた長さで割る。戻る長さを数えると鍵は重くなるだけなので、数えずに
    並べておき、列の先頭に来た組だけを数えて並べ直す。"""

    def __init__(
        self, links: PointLinks, transitions: Transitions, costs: tuple[np.ndarray, np.ndarray], length_m: np.ndarray, start_cost: np.ndarray,
        ends_at: int, cells: LinkCells, band: LengthBand, before_m: float, rules: RouteRules, max_kept: int, edge_from: np.ndarray,
        edge_to: np.ndarray, *, new_ground: bool,
    ):
        """途中の点の0番から`ends_at`番までの経路の列。`costs`は離れるレグ・着くレグの区間の費用、`start_cost`は区間ごとの、そこから走り出す
        ときの費用（走り出せなければ無限大）、`before_m`は手前に付く道の長さで、`band`の全長に入る。`max_kept`は採る数の上限。"""
        self._transitions, self._costs, self._cells, self._new_ground = transitions, costs, cells, new_ground
        network = self._network = link_network(links, transitions, *costs, length_m, rules.detour_window_m, rules.detour_max_ratio)
        onward, longest_m = onward_links(links, transitions, ends_at), band.upper_m - before_m
        starts = np.where(links.start_point == 0, start_cost[links.edges[links.offsets[:-1]]], np.inf)
        with ThreadPoolExecutor(1) as pool:
            growing = pool.submit(grown_half, network, onward, starts, band.target_m, longest_m, front=True)
            back = self._back = grown_half(network, onward, np.where(links.end_point == ends_at, 0.0, np.inf), band.target_m, longest_m, front=False)
            front = self._front = growing.result()
        joins = self._joins = joined_halves(front, back, float(before_m), float(band.lower_m), float(band.upper_m))
        self._bounds = (float(before_m), float(band.lower_m), float(band.upper_m), float(rules.retrace_max_m), float(rules.return_after_m))
        cell_count, remembered = int(cells.cell.max(initial=-1)) + 1, max_kept + _REMEMBERED
        self._visits = _Visits(np.full(cell_count, -1, dtype=np.int64), np.zeros(cell_count, dtype=np.int64),
                               np.zeros((cell_count, remembered), dtype=np.bool_))
        self._overlap_max, self._taken_cells = np.full(remembered, np.inf), [np.zeros(0, dtype=np.int32)] * remembered
        self._overlap_ratio, self._max_kept, self._kept, self._dropped = rules.max_overlap_ratio, max_kept, 0, 0
        self._order = np.argsort(joins.key, kind="stable")
        self._original = front.previous.copy(), back.previous.copy()
        self._heap, self._waiting, self._at, self._tick = empty_heap(1024, False), 0, 0, 0
        nodes = int(max(edge_from.max(), edge_to.max())) + 1
        self._bypasses = _Bypasses(edge_from, edge_to, np.full(nodes, -1), np.full(_BYPASSES, -1), np.zeros((_BYPASSES, 3), dtype=np.int64),
                                   np.zeros((_BYPASSES, 2)), np.full(nodes, -1), np.zeros(nodes, dtype=np.int64))
        self._bypass_count = 0

    def next(self) -> LoopCandidate | None:
        """次に軽い組。残っていなければNone。"""
        self._heap, self._waiting, self._at, self._tick, seats, joint, key, pair = _next_pair(
            self._network, self._front, self._back, self._joins, self._cells, self._visits, self._overlap_max, *self._bounds,
            self._new_ground, self._order, *self._original, self._heap, self._waiting, self._at, self._tick, self._bypasses)
        if pair < 0:
            return None
        links, offsets = seats % len(self._front.link_m), self._network.links.offsets
        sizes = offsets[links + 1] - offsets[links]
        edges = self._network.links.edges[range_positions(offsets[links], sizes)]
        return LoopCandidate(key, edges, int(sizes[:joint].sum()), links, seats, joint, pair)

    def keep(self, candidate: LoopCandidate) -> None:
        """採った。重なりの多い組は、もう出さない。"""
        self._remember(candidate, self._kept % self._max_kept, self._overlap_ratio)
        self._kept += 1

    def drop(self, candidate: LoopCandidate) -> None:
        """断った。ほとんど同じ組は、もう出さない。"""
        self._remember(candidate, self._max_kept + self._dropped % _REMEMBERED, _SAME_RATIO)
        self._dropped += 1

    def _remember(self, candidate: LoopCandidate, column: int, ratio: float) -> None:
        start = self._cells.start
        cells = self._cells.cell[range_positions(start[candidate.links], start[candidate.links + 1] - start[candidate.links])]
        self._visits.taken[self._taken_cells[column], column] = False
        self._visits.taken[cells, column] = True
        self._taken_cells[column], self._overlap_max[column] = cells, ratio

    def reject(self, candidate: LoopCandidate, start: int, stop: int, bypass: Bypass | None) -> None:
        """組の`start`〜`stop`番目の手前の区間が遠回りだった。そこを含む席を入れ直して、組を列へ戻す。`bypass`は、代わりに
        走れる抜け道。"""
        known, k = self._bypasses, self._bypass_count
        if bypass is not None and k < _BYPASSES:
            edges = bypass.edges
            known.ends[k] = (bypass.end_node, *((edges[0], edges[-1]) if len(edges) else (-1, -1)))
            known.cost[k] = [cost[edges].sum(dtype=np.float64) + self._transitions.costs_along(edges).sum() for cost in self._costs]
            known.after[k], known.head[bypass.start_node] = known.head[bypass.start_node], k
            self._bypass_count += 1
        if _marked(self._front, self._back, candidate.seats, candidate.joint, *_links_over(self._network.links.offsets, candidate.links, start, stop)):
            self._heap, self._waiting = heap_push(self._heap, self._waiting, candidate.key, candidate.pair)


@njit(cache=True, nogil=True)
def _links_over(offsets: np.ndarray, links: np.ndarray, start: int, stop: int) -> tuple[int, int]:
    """並びの`start`〜`stop`番目の手前の区間に掛かる最初と最後の道。端が道の切れ目なら、曲がる費用の決まる隣の道も入れる。"""
    first, last, head = 0, len(links) - 1, 0
    for k in range(len(links)):
        if head < start:
            first = k
        head += offsets[links[k] + 1] - offsets[links[k]]
        if head > stop:
            last = k
            break
    return first, last


@njit(cache=True, nogil=True)
def _detour_by_bypass(network: LinkNetwork, opened: _Opened, known: _Bypasses, tick: int, scratch: _Scratch) -> tuple[int, int]:
    """開いた並びの、覚えた抜け道に替えると遠回りになる区間の始まりと終わり。無ければ-1。"""
    edge = scratch.edge
    for begin in range(opened.edges - 1, 0, -1):
        reached = known.edge_to[edge[begin]]
        known.tick[reached], known.place[reached] = tick, begin + 1
        k = known.head[known.edge_from[edge[begin]]]
        while k >= 0:
            node, first, last = known.ends[k]
            stop = known.place[node] if known.tick[node] == tick else 0
            if 0 < stop < opened.edges and first != edge[begin]:
                start, ending = _replaced(network, opened, scratch, begin, stop, first, last, known.cost[k, 0], known.cost[k, 1])
                if start >= 0:
                    return start, ending
            k = known.after[k]
    return -1, -1


@njit(cache=True, nogil=True)
def _marked(front: Half, back: Half, seats: np.ndarray, joint: int, first: int, last: int) -> bool:
    """`first`〜`last`番目の道が前半か後半に収まれば、それを含む一番短い並びの席に印を付ける。"""
    if last < joint:
        front.mark[seats[last]] = _REJECTED
    elif first - 1 >= joint:
        back.mark[seats[first - 1]] = _REJECTED
    else:
        return False
    return True


@njit(cache=True, nogil=True)
def _returned_cells(links: np.ndarray, cells: LinkCells, visits: _Visits, tick: int, return_after_m: float) -> tuple[int, int]:
    """並びが通る升目の数と、一度離れてから戻った升目の数。"""
    walked = returned = 0
    for link in links:
        for cell in cells.cell[cells.start[link]:cells.start[link + 1]]:
            walked += 1
            if visits.tick[cell] != tick:
                visits.tick[cell], visits.when[cell] = tick, walked
            elif (walked - visits.when[cell]) * cells.step_m > return_after_m:
                returned += 1
    return walked, returned


@njit(cache=True, nogil=True)
def _overlaps(links: np.ndarray, cells: LinkCells, visits: _Visits, overlap_max: np.ndarray, walked: int) -> bool:
    """覚えた候補のどれかと、決めた割合より多く重なるか。"""
    shared = np.zeros(len(overlap_max), dtype=np.int32)
    for link in links:
        for cell in cells.cell[cells.start[link]:cells.start[link + 1]]:
            for k in range(len(shared)):
                shared[k] += visits.taken[cell, k]
    return bool(np.any(shared > overlap_max * walked))


@njit(cache=True, nogil=True)
def _chain(previous: np.ndarray, seat: int, seats: np.ndarray, size: int) -> int:
    while seat >= 0:
        seats[size] = seat
        size += 1
        seat = previous[seat]
    return size


@njit(cache=True, nogil=True)
def _pushed(heap: tuple, waiting: int, key: float, pair: int) -> tuple:
    """`heap_push`は呼ぶ所へ展開されるので、呼ぶ所の多い`_next_pair`のコンパイルが長くならないよう、ここで1度だけ展開する。"""
    return heap_push(heap, waiting, key, pair)


@njit(cache=True, nogil=True)
def _popped(heap: tuple, waiting: int) -> tuple[float, int, int]:
    return heap_pop(heap, waiting)


@njit(cache=True, nogil=True)
def _next_pair(
    network: LinkNetwork, front: Half, back: Half, joins: Joins, cells: LinkCells, visits: _Visits, overlap_max: np.ndarray,
    before_m: float, shortest_m: float, longest_m: float, retrace_max_m: float, return_after_m: float, new_ground: bool, order: np.ndarray,
    front_original: np.ndarray, back_original: np.ndarray, heap: tuple, waiting: int, at: int, tick: int, bypasses: _Bypasses,
) -> tuple:
    """`LoopQueue.next`の本体。戻りの最後は組の番号（残っていなければ-1）。"""
    count, scratch = len(front.link_m), front.scratch
    seats, back_seats, run = (np.empty(2 * _MAX_LINKS, dtype=np.int64), np.empty(2 * _MAX_LINKS, dtype=np.int64),
                              np.empty(2 * _MAX_LINKS, dtype=np.int64))
    while at < len(order) or waiting > 0:
        if waiting == 0 or (at < len(order) and joins.key[order[at]] < heap[0][0]):
            pair, key = order[at], float(joins.key[order[at]])
            at += 1
            if new_ground:
                joint = _chain(front_original, joins.front[pair], seats, 0)
                seats[:joint] = seats[:joint][::-1].copy()
                size = _chain(back_original, back_original[joins.back[pair]], seats, joint)
                tick += 1
                returned_m = _returned_cells(seats[:size] % count, cells, visits, tick, return_after_m)[1] * cells.step_m
                key *= joins.length_m[pair] / max(joins.length_m[pair] - returned_m, 1.0)
            heap, waiting = _pushed(heap, waiting, key, pair)
            continue
        key, pair, waiting = _popped(heap, waiting)
        joint = _mended(network, front, joins.front[pair], seats, run)
        behind = _mended(network, back, joins.back[pair], back_seats, run) if joint > 0 else 0
        if behind == 0:
            continue
        seats[:joint] = seats[:joint][::-1].copy()
        size = joint + behind - 1
        seats[joint:size] = back_seats[1:behind]
        links = seats[:size] % count
        tick += 1
        opened = _opened(network, links, 0, joint, scratch)
        start, stop = _detour_between_points(network, links, opened, scratch)
        if start < 0:
            start, stop = _detour_by_bypass(network, opened, bypasses, tick, scratch)
        if start >= 0:
            if _marked(front, back, seats[:size], joint, *_links_over(network.links.offsets, links, start, stop)):
                heap, waiting = _pushed(heap, waiting, key, pair)
            continue
        walked, returned = _returned_cells(links, cells, visits, tick, return_after_m)
        returned_m = returned * cells.step_m
        if returned_m > retrace_max_m:
            continue
        if (front.refilled[seats[:joint]] > 0).any() or (back.refilled[back_seats[:behind]] > 0).any():
            front_cost, front_m = _measured(front, seats[joint - 1])
            back_cost, back_m = _measured(back, back_seats[0])
            shared = links[joint - 1]
            length_m = before_m + front_m + back_m - front.link_m[shared]
            if not shortest_m <= length_m <= longest_m:
                continue
            now = (front_cost + back_cost - back.link_cost[shared]) / max(length_m - (returned_m if new_ground else 0.0), 1.0)
            if now > key * (1 + 1e-6):
                heap, waiting = _pushed(heap, waiting, now, pair)
                continue
            # 手前の席を2度入れ直すと、1度目より軽くなることがある。
            key = now
        if not _overlaps(links, cells, visits, overlap_max, walked):
            return heap, waiting, at, tick, seats[:size].copy(), joint, key, pair
    return heap, waiting, at, tick, seats[:0].copy(), 0, math.inf, -1
