"""近道の表から、途中の点どうしを結ぶ道と、途中の点から周りの区間までの費用を引く。

近道の形（`domain/shortcut_shape.py`）から探索範囲で使う区間の分だけを切り出し（`ShortcutTable.of`）、離れるレグと着くレグの費用を
入れてから、途中の点をいくつかずつまとめて引く（`links_between`）。1つの点から引くのは、上る近道をたどり、着いた所から下る近道を順位の
高いほうから順にたどる1回の走査で済む（PHAST。Delling・Goldberg・Nowatzyk・Werneck 2011）。
"""
from concurrent.futures import ThreadPoolExecutor
from typing import NamedTuple

import numpy as np
from numba import njit
from app.domain.place_cells import cells_of
from app.domain.road_network import RoadNetwork
from app.domain.routing import Entries, Transitions
from app.domain.search_graph import EDGE_VALUE_DTYPE, SEARCH_INDEX_DTYPE, CsrGraphStructure, kept_rows, kernel_array, range_positions, reversed_rows
from app.domain.shortcut_shape import shortcut_positions

#: 近道の費用の列: 離れるレグの一番軽い道の費用・その同じ道を着くレグの重みで測った費用・着くレグの一番軽い道の費用。
_OUTBOUND, _OUTBOUND_PRICED_INBOUND, _INBOUND = range(3)
#: まとめて引く点の数。
_LANES = 16
_WORKERS = 2
#: 点から区間までの費用を置くかたまりの、順位の数（2の`REACH_BLOCK_SHIFT`乗）。
REACH_BLOCK_SHIFT = 6
_BLOCK = 1 << REACH_BLOCK_SHIFT
#: 点の周りの、近道をたどって費用を引く範囲を、結ぶ道の長さの上限より広げる幅（m）。
_MARGIN_M = 500.0
#: 道をさかのぼるとき、単精度の足し算の順の違いで生まれる費用の差を同じとみなす幅（秒）。
_SAME_COST = 0.02


class _Shortcuts(NamedTuple):
    """低いほうの順位ごとに並ぶ近道（`domain/road_network.py: RoadNetwork`の`shortcut_*`と同じ並び）と、その費用。"""

    start: np.ndarray
    high: np.ndarray
    cost: np.ndarray


class ShortcutTable(NamedTuple):
    """探索範囲で使う区間の近道と、2つのレグの費用。順位は使う区間だけで詰めた番号。"""

    # 順位→区間の番号と、区間の番号→順位（使わない区間は-1）。
    edges: np.ndarray
    order: np.ndarray
    parent: np.ndarray
    up: _Shortcuts
    down: _Shortcuts

    @staticmethod
    def of(network: RoadNetwork, network_rows: np.ndarray, usable: np.ndarray, transitions: Transitions, outbound_cost: np.ndarray,
           inbound_cost: np.ndarray) -> "ShortcutTable":
        """`network_rows`は区間の番号→道路網の行、`usable`は使う区間（区間の番号順の真偽）、費用は区間ごと。"""
        whole = np.where(usable, network.shortcut_order[network_rows], -1)
        edges = np.argsort(whole, kind="stable")[np.count_nonzero(whole < 0):]
        kept = whole[edges]
        order = np.full(len(whole), -1, dtype=SEARCH_INDEX_DTYPE)
        order[edges] = np.arange(len(edges))
        renumbered = np.full(len(network.shortcut_parent), -1, dtype=SEARCH_INDEX_DTYPE)
        renumbered[kept] = np.arange(len(edges))

        def among_kept(start: np.ndarray, high: np.ndarray) -> _Shortcuts:
            counts = start[kept + 1] - start[kept]
            found = renumbered[high[range_positions(start[kept], counts)]]
            begin, inside = kept_rows(np.concatenate([[0], np.cumsum(counts)]), found, found >= 0)
            return _Shortcuts(begin, inside, np.full((len(inside), 3), np.inf, dtype=EDGE_VALUE_DTYPE))

        up = among_kept(network.shortcut_up_start, network.shortcut_up_to)
        down = among_kept(network.shortcut_down_start, network.shortcut_down_from)
        before = order[np.repeat(np.arange(len(order)), np.diff(transitions.indptr))]
        after = order[transitions.target]
        for shortcuts, low, high, direct in ((up, before, after, before < after), (down, after, before, before > after)):
            taken = direct & (low >= 0) & (high >= 0)
            at = shortcut_positions(shortcuts.start, shortcuts.high, low[taken].astype(np.int64), high[taken].astype(np.int64))
            arrived, turn = transitions.target[taken], transitions.cost[taken]
            shortcuts.cost[at, _OUTBOUND] = turn + outbound_cost[arrived]
            shortcuts.cost[at, _OUTBOUND_PRICED_INBOUND] = shortcuts.cost[at, _INBOUND] = turn + inbound_cost[arrived]
        _lighten(up, reversed_rows(up.start, up.high), down, reversed_rows(down.start, down.high))
        return ShortcutTable(edges, order, _kept_parents(kernel_array(network.shortcut_parent, SEARCH_INDEX_DTYPE), renumbered, len(edges)), up, down)


@njit(cache=True, nogil=True)
def _kept_parents(parent: np.ndarray, renumbered: np.ndarray, count: int) -> np.ndarray:
    """使う順位ごとの、親をたどって最初に会う使う順位（無ければ-1）。"""
    nearest = np.full(len(parent), -1, dtype=SEARCH_INDEX_DTYPE)
    kept = np.full(count, -1, dtype=SEARCH_INDEX_DTYPE)
    for order in range(len(parent) - 1, -1, -1):
        above = parent[order]
        if above >= 0:
            nearest[order] = renumbered[above] if renumbered[above] >= 0 else nearest[above]
        if renumbered[order] >= 0:
            kept[renumbered[order]] = nearest[order]
    return kept


@njit(cache=True, nogil=True)
def _lighten(up: _Shortcuts, up_under: tuple, down: _Shortcuts, down_under: tuple) -> None:
    """近道の費用を、もっと低い順位の区間を挟む2本の近道の和で、下から順に軽くする。`*_under`は`reversed_rows`で引き直した近道。"""
    count = len(up.start) - 1
    up_mark, down_mark = np.zeros(count, dtype=np.int64), np.zeros(count, dtype=np.int64)
    for order in range(count):
        for shortcuts, mark in ((up, up_mark), (down, down_mark)):
            for k in range(shortcuts.start[order], shortcuts.start[order + 1]):
                mark[shortcuts.high[k]] = k
        # `order`から下って上る道が`order`の上る近道に、下って上って`order`に着く道が下る近道になる。
        for (begin, low, at), into, (start, high, onward), mark in ((down_under, down.cost, up, up_mark), (up_under, up.cost, down, down_mark)):
            for q in range(begin[order], begin[order + 1]):
                first = into[at[q]]
                if first[_OUTBOUND] == np.inf and first[_INBOUND] == np.inf:
                    continue
                for k in range(start[low[q] + 1] - 1, start[low[q]] - 1, -1):
                    if high[k] <= order:
                        break
                    whole = onward[mark[high[k]]]
                    outbound = first[_OUTBOUND] + onward[k, _OUTBOUND]
                    if outbound < whole[_OUTBOUND]:
                        whole[_OUTBOUND] = outbound
                        whole[_OUTBOUND_PRICED_INBOUND] = first[_OUTBOUND_PRICED_INBOUND] + onward[k, _OUTBOUND_PRICED_INBOUND]
                    whole[_INBOUND] = min(whole[_INBOUND], first[_INBOUND] + onward[k, _INBOUND])


# --- 途中の点から引く ---


class PointReach(NamedTuple):
    """途中の点を出て、近くの区間を走り終えるまでの、離れるレグで一番軽い道の費用。区間の順位のかたまりごとに、届いた所だけを持つ。"""

    # 区間の番号→順位（使わない区間は-1）。
    order: np.ndarray
    # (点, 順位のかたまり)→下の表の行（どこにも届かなければ-1）。
    block: np.ndarray
    # (レグ, 行, かたまりの中の順位)ごとの費用。レグの0は離れるレグの重み、1は同じ道を着くレグの重みで測ったもの。届かなければ0が無限大。
    cost: np.ndarray
    # (行, かたまりの中の順位)ごとの、最初の区間（点を出る区間の何番目か）。
    first: np.ndarray
    # 点ごとの、点を出る区間の範囲と、その区間。
    leaving_start: np.ndarray
    leaving: np.ndarray


class PointPairs(NamedTuple):
    """途中の点の組ごとの、離れるレグで一番軽い道の費用（0番の軸は`PointReach.cost`と同じ）・最初と最後の区間（引いていない組は無限大と-1）。"""

    cost: np.ndarray
    first: np.ndarray
    last: np.ndarray


class PointLinks(NamedTuple):
    """途中の点を結ぶ、間にほかの点を通らない一番軽い道。始まりの点の順に並ぶ。"""

    start_point: np.ndarray
    end_point: np.ndarray
    # 道ごとの、`edges`の中の範囲。
    offsets: np.ndarray
    edges: np.ndarray
    pairs: PointPairs
    reach: PointReach


def links_between(
    table: ShortcutTable, transitions: Transitions, points: np.ndarray, csr: CsrGraphStructure, edge_from: np.ndarray, length_m: np.ndarray,
    outbound_cost: np.ndarray, inbound_cost: np.ndarray, node_place: tuple[np.ndarray, np.ndarray], node_e7: tuple[np.ndarray, np.ndarray],
    link_max_m: float, reach_max_cost: float,
) -> PointLinks:
    """途中の点`points`（Nodeの番号）を結ぶ、最後の区間へ入るまでが`link_max_m`以下の道。`node_place`はNodeの平面の位置（m）、`node_e7`は座標の単位の経度・緯度。
    区間までの費用は`reach_max_cost`まで持つ。"""
    count, node_count, edge_to = len(points), csr.node_count, csr.indices
    x, y = (kernel_array(values, np.float64) for values in node_place)
    leaving_start, leaving_edges = kept_rows(csr.indptr, np.arange(len(edge_to)), table.order >= 0)
    counts = leaving_start[points + 1] - leaving_start[points]
    reach_start, leaving = np.concatenate([[0], np.cumsum(counts)]), leaving_edges[range_positions(leaving_start[points], counts)]
    point_of = np.full(node_count, -1, dtype=np.int64)
    point_of[points] = np.arange(count)
    pairs = PointPairs(np.full((2, count, count), np.inf), *np.full((2, count, count), -1, dtype=SEARCH_INDEX_DTYPE))
    longitude, latitude = (values[points] for values in node_e7)
    nearby = np.argsort(cells_of(longitude, latitude, longitude, latitude)[1], kind="stable")
    backward = transitions.reversed

    def around(group: np.ndarray) -> tuple[np.ndarray, ...]:
        return _links_from(
            group, points, x, y, x[edge_to[table.edges]], y[edge_to[table.edges]], float(link_max_m), float(reach_max_cost), table,
            backward.indptr, backward.target, backward.cost, point_of, kernel_array(edge_from, np.int64), *csr.arriving,
            reach_start, leaving, kernel_array(length_m, np.float64), kernel_array(outbound_cost, EDGE_VALUE_DTYPE),
            kernel_array(inbound_cost, EDGE_VALUE_DTYPE), *pairs)

    groups = [nearby[at:at + _LANES] for at in range(0, count, _LANES)]
    with ThreadPoolExecutor(_WORKERS) as pool:
        found = list(pool.map(around, groups))
    start_point, end_point, size, flat, blocks, costs, first = zip(*found, strict=True)
    block = np.full((count, blocks[0].shape[1]), -1, dtype=SEARCH_INDEX_DTYPE)
    before = 0
    for group, rows, starts in zip(groups, blocks, first, strict=True):
        block[group] = np.where(rows >= 0, rows + before, -1)
        before += len(starts)
    reach = PointReach(table.order, block, np.concatenate(costs, axis=1), np.concatenate(first), reach_start, leaving)
    start, sizes = np.concatenate(start_point), np.concatenate(size)
    by_start = np.argsort(start, kind="stable")
    at = np.cumsum(sizes) - sizes
    return PointLinks(
        start[by_start], np.concatenate(end_point)[by_start], np.concatenate([[0], np.cumsum(sizes[by_start])]),
        np.concatenate(flat)[range_positions(at[by_start], sizes[by_start])], pairs, reach)


@njit(cache=True, nogil=True)
def _orders_around(
    point_x: np.ndarray, point_y: np.ndarray, state_x: np.ndarray, state_y: np.ndarray, reach_m: float, parent: np.ndarray, needed: np.ndarray,
) -> np.ndarray:
    """どれかの点から`reach_m`以内で終わる区間と`needed`の区間と、その親をたどった先の全部の順位（高い順）。"""
    west, east, south, north = point_x.min() - reach_m, point_x.max() + reach_m, point_y.min() - reach_m, point_y.max() + reach_m
    for order in range(len(parent)):
        if not needed[order] and west <= state_x[order] <= east and south <= state_y[order] <= north:
            for k in range(len(point_x)):
                if (state_x[order] - point_x[k]) ** 2 + (state_y[order] - point_y[k]) ** 2 <= reach_m * reach_m:
                    needed[order] = True
                    break
        if needed[order]:
            if parent[order] >= 0:
                needed[parent[order]] = True
    return np.flatnonzero(needed)[::-1].copy()


@njit(cache=True, nogil=True)
def _with_ancestors(orders: np.ndarray, parent: np.ndarray) -> np.ndarray:
    """`orders`と、その親をたどった先の全部の順位（低い順）。"""
    found = set(orders)
    for order in orders:
        above = parent[order]
        while above >= 0 and above not in found:
            found.add(above)
            above = parent[above]
    return np.sort(np.array(list(found)))


@njit(cache=True, nogil=True)
def _climb(
    lane: int, leaving: np.ndarray, table: ShortcutTable, outbound_cost: np.ndarray, inbound_cost: np.ndarray, place: np.ndarray,
    cost: np.ndarray, priced: np.ndarray, first: np.ndarray,
) -> None:
    """点を出る区間`leaving`から、上る近道だけで着ける順位までの費用を、`lane`列へ書く。"""
    start, high, shortcut = table.up
    for k in range(len(leaving)):
        at = place[table.order[leaving[k]]]
        cost[at, lane], priced[at, lane], first[at, lane] = outbound_cost[leaving[k]], inbound_cost[leaving[k]], k
    for low in _with_ancestors(table.order[leaving], table.parent):
        at = place[low]
        if cost[at, lane] == np.inf:
            continue
        for k in range(start[low], start[low + 1]):
            whole, to = cost[at, lane] + shortcut[k, _OUTBOUND], place[high[k]]
            if whole < cost[to, lane]:
                cost[to, lane], priced[to, lane] = whole, priced[at, lane] + shortcut[k, _OUTBOUND_PRICED_INBOUND]
                first[to, lane] = first[at, lane]


@njit(cache=True, nogil=True, fastmath={"nnan", "nsz"})
def _descend(orders: np.ndarray, place: np.ndarray, down: _Shortcuts, cost: np.ndarray, priced: np.ndarray, first: np.ndarray) -> None:
    """高い順位から順に、下る近道で着く費用へ全部の列を軽くする。"""
    start, high, shortcut = down
    for at in range(len(orders)):
        for k in range(start[orders[at]], start[orders[at] + 1]):
            if shortcut[k, _OUTBOUND] == np.inf:
                continue
            above = place[high[k]]
            for lane in range(_LANES):
                whole = cost[above, lane] + shortcut[k, _OUTBOUND]
                lighter = whole < cost[at, lane]
                cost[at, lane] = whole if lighter else cost[at, lane]
                priced[at, lane] = priced[above, lane] + shortcut[k, _OUTBOUND_PRICED_INBOUND] if lighter else priced[at, lane]
                first[at, lane] = first[above, lane] if lighter else first[at, lane]


@njit(cache=True, nogil=True, inline="always")
def _place_of(edge: int, order: np.ndarray, place: np.ndarray) -> int:
    return place[order[edge]] if order[edge] >= 0 else -1


@njit(cache=True, nogil=True)
def _previous(
    edge: int, lane: int, back_start: np.ndarray, back_from: np.ndarray, back_turn: np.ndarray, order: np.ndarray, place: np.ndarray,
    cost: np.ndarray,
) -> tuple[int, float]:
    """`edge`へ一番軽く着く道の1つ手前の区間（無ければ-1）と、`edge`へ曲がるまでの費用。手前ほど軽い区間だけを見るので、続けてさかのぼっても
    同じ区間へは戻らない。"""
    previous, lowest, own = -1, np.inf, cost[_place_of(edge, order, place), lane]
    for entry in range(back_start[edge], back_start[edge + 1]):
        at = _place_of(back_from[entry], order, place)
        if at >= 0 and cost[at, lane] < own and cost[at, lane] + back_turn[entry] < lowest:
            previous, lowest = back_from[entry], cost[at, lane] + back_turn[entry]
    return previous, lowest


@njit(cache=True, nogil=True)
def _links_from(
    group: np.ndarray, points: np.ndarray, x: np.ndarray, y: np.ndarray, state_x: np.ndarray, state_y: np.ndarray, link_max_m: float,
    reach_max_cost: float, table: ShortcutTable, back_start: np.ndarray, back_from: np.ndarray, back_turn: np.ndarray,
    point_of: np.ndarray, edge_from: np.ndarray, arriving_start: np.ndarray, arriving: np.ndarray, leaving_start: np.ndarray,
    leaving: np.ndarray, length_m: np.ndarray, outbound_cost: np.ndarray, inbound_cost: np.ndarray, pair_cost: np.ndarray,
    pair_first: np.ndarray, pair_last: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """点の組`group`を始まりとする道（始まり・終わり・区間の数・区間）と、点から区間までの費用（`PointReach`のかたまり）。点の組の費用は
    `pair_*`の自分の行へ書く。"""
    order, parent = table.order, table.parent
    needed = np.zeros(len(parent), dtype=np.bool_)
    for point in group:
        for edge in leaving[leaving_start[point]:leaving_start[point + 1]]:
            needed[order[edge]] = True
    orders = _orders_around(x[points[group]], y[points[group]], state_x, state_y, link_max_m + _MARGIN_M, parent, needed)
    place = np.full(len(parent), -1, dtype=np.int64)
    place[orders] = np.arange(len(orders))
    cost = np.full((len(orders), _LANES), np.inf, dtype=np.float32)
    priced, first = np.zeros((len(orders), _LANES), dtype=np.float32), np.zeros((len(orders), _LANES), dtype=np.int8)
    for lane in range(len(group)):
        _climb(lane, leaving[leaving_start[group[lane]]:leaving_start[group[lane] + 1]], table, outbound_cost, inbound_cost, place, cost, priced, first)
    _descend(orders, place, table.down, cost, priced, first)

    start_point, end_point, size = [np.int64(0) for _ in range(0)], [np.int64(0) for _ in range(0)], [np.int64(0) for _ in range(0)]
    flat = [np.int32(0) for _ in range(0)]
    # 区間ごとの、点からそこまでの道が間にほかの点を通るか（0=まだ・1=通る・2=通らない）。
    verdict = np.zeros(len(orders), dtype=np.int8)
    for lane in range(len(group)):
        point = group[lane]
        verdict[:] = 0
        for other in range(len(points)):
            if other == point or (x[points[other]] - x[points[point]]) ** 2 + (y[points[other]] - y[points[point]]) ** 2 > link_max_m**2:
                continue
            lightest, last, direct, direct_last = np.inf, -1, np.inf, -1
            for edge in arriving[arriving_start[points[other]]:arriving_start[points[other] + 1]]:
                at = _place_of(edge, order, place)
                if at < 0 or cost[at, lane] == np.inf:
                    continue
                if cost[at, lane] < lightest:
                    lightest, last = cost[at, lane], edge
                if cost[at, lane] >= direct:
                    continue
                walked = [at]
                current = edge
                while verdict[at] == 0:
                    if point_of[edge_from[current]] >= 0:
                        verdict[at] = 2 if point_of[edge_from[current]] == point else 1
                        break
                    previous, before = _previous(current, lane, back_start, back_from, back_turn, order, place, cost)
                    if previous < 0 or before + outbound_cost[current] > cost[at, lane] + _SAME_COST:
                        verdict[at] = 1
                        break
                    current = previous
                    at = _place_of(current, order, place)
                    walked.append(at)
                for passed in walked:
                    verdict[passed] = verdict[at]
                if verdict[at] == 2:
                    direct, direct_last = cost[walked[0], lane], edge
            if last >= 0:
                at = _place_of(last, order, place)
                pair_cost[0, point, other], pair_cost[1, point, other] = cost[at, lane], priced[at, lane]
                pair_first[point, other], pair_last[point, other] = leaving[leaving_start[point] + first[at, lane]], last
            if direct_last < 0:
                continue
            path = [np.int32(direct_last)]
            along_m = 0.0
            while point_of[edge_from[path[-1]]] != point:
                path.append(np.int32(_previous(int(path[-1]), lane, back_start, back_from, back_turn, order, place, cost)[0]))
                along_m += length_m[path[-1]]
            if along_m <= link_max_m:
                start_point.append(np.int64(point))
                end_point.append(np.int64(other))
                size.append(np.int64(len(path)))
                flat.extend(path[::-1])
    blocks, costs, start = _packed(orders, cost, priced, first, len(group), len(parent), reach_max_cost)
    return np.array(start_point), np.array(end_point), np.array(size), np.array(flat), blocks, costs, start


@njit(cache=True, nogil=True)
def _packed(
    orders: np.ndarray, cost: np.ndarray, priced: np.ndarray, first: np.ndarray, lanes: int, count: int, reach_max_cost: float,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """列ごとの費用のうち`reach_max_cost`までのものを、順位のかたまりごとに詰めた`PointReach`の表（列は点の並び）。"""
    row = np.full((lanes, (count >> REACH_BLOCK_SHIFT) + 1), -1, dtype=SEARCH_INDEX_DTYPE)
    rows = 0
    for at in range(len(orders)):
        block = orders[at] >> REACH_BLOCK_SHIFT
        for lane in range(lanes):
            if row[lane, block] < 0 and cost[at, lane] <= reach_max_cost:
                row[lane, block] = rows
                rows += 1
    packed = np.full((2, rows, _BLOCK), np.inf, dtype=np.float32)
    start = np.zeros((rows, _BLOCK), dtype=np.int8)
    for at in range(len(orders)):
        block, column = orders[at] >> REACH_BLOCK_SHIFT, orders[at] & (_BLOCK - 1)
        for lane in range(lanes):
            if cost[at, lane] <= reach_max_cost:
                into = row[lane, block]
                packed[0, into, column], packed[1, into, column], start[into, column] = cost[at, lane], priced[at, lane], first[at, lane]
    return row, packed, start


# --- 2つの区間の間を引く ---


class LightestCosts:
    """区間からNodeまでの、一番軽い道の費用を引く。両端から上る近道だけをたどり、出会った所の和の最小を採る。作業の場所を持つ。1つを同時に
    2つのスレッドから使わない。"""

    def __init__(self, table: ShortcutTable, csr: CsrGraphStructure):
        self._table, (self._start, self._arriving) = table, csr.arriving
        self._work = np.full(len(table.edges), np.inf), np.full(len(table.edges), np.inf)

    def to(self, entries: Entries, goal: int, onward: tuple[Transitions, int] | None, *, edge_cost: np.ndarray, inbound: bool) -> float:
        """`entries`の区間から`goal`へ着くまでの費用。道が無ければ無限大。`edge_cost`は区間の費用で、`inbound`なら着くレグ、でなければ
        離れるレグのもの。`onward`は`goal`のあとに走る区間へ曲がる遷移と、その区間で、曲がる費用も含めて最小にする。"""
        table = self._table
        begin = entries.states[table.order[entries.states] >= 0]
        begin_cost = entries.cost[table.order[entries.states] >= 0] + edge_cost[begin]
        end = self._arriving[self._start[goal]:self._start[goal + 1]]
        end = end[table.order[end] >= 0]
        end_cost = np.zeros(len(end))
        if onward is not None:
            end_cost[:] = [onward[0].costs_along(np.array([state, onward[1]]))[0] for state in end.tolist()]
        if len(begin) == 0 or len(end) == 0:
            return np.inf
        return float(_lightest(
            table.order[begin], kernel_array(begin_cost, np.float64), table.order[end], end_cost, _INBOUND if inbound else _OUTBOUND, table, *self._work))


@njit(cache=True, nogil=True)
def _climb_costs(orders: np.ndarray, first_cost: np.ndarray, column: int, parent: np.ndarray, shortcuts: _Shortcuts, cost: np.ndarray) -> np.ndarray:
    """`orders`から上る近道だけで着ける順位までの費用を`cost`へ書き、書いた順位を返す。"""
    start, high, shortcut = shortcuts
    climbed = _with_ancestors(orders, parent)
    for i in range(len(orders)):
        cost[orders[i]] = min(cost[orders[i]], first_cost[i])
    for low in climbed:
        for k in range(start[low], start[low + 1]):
            cost[high[k]] = min(cost[high[k]], cost[low] + shortcut[k, column])
    return climbed


@njit(cache=True, nogil=True)
def _lightest(
    begin: np.ndarray, begin_cost: np.ndarray, end: np.ndarray, end_cost: np.ndarray, column: int, table: ShortcutTable, ahead: np.ndarray,
    behind: np.ndarray,
) -> float:
    from_begin = _climb_costs(begin, begin_cost, column, table.parent, table.up, ahead)
    from_end = _climb_costs(end, end_cost, column, table.parent, table.down, behind)
    lightest = np.inf
    for order in from_begin:
        lightest = min(lightest, ahead[order] + behind[order])
        ahead[order] = np.inf
    for order in from_end:
        behind[order] = np.inf
    return lightest
