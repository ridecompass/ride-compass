"""近道の表に費用を入れ、2つの区間の間の一番軽い費用を引く。

形（`domain/shortcut_shape.py`）は、区間に順位を付け、順位の低い区間を挟む道を1本の近道にまとめたもの。2つの区間の間の一番軽い道は、始まりから順位を
上る近道と、終わりへ順位を下る近道が、両方の先祖のどれかで出会う道になる（Customizable Contraction Hierarchies。Dibbelt・Strasser・Wagner
2016）。同じ道をすぐ戻る遷移は形に入らないので、その場で折り返す道は、使う側が2つの道をつないで比べる。区間ごとに先祖までの費用を並べておけば（`_reach`）、組の費用は、同じ先祖の2つの和の一番小さいもので済む（`between`）。1つの区間と全部の区間の間の
費用は、先祖までの費用を、順位の高いほうから1回だけ下へ配れば出る（`_spread`）。
"""

from collections.abc import Mapping
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

import numpy as np
from numba import njit

from app.domain.road_costs import RoadCosts
from app.domain.road_network import RoadNetwork
from app.domain.search_graph import SEARCH_INDEX_DTYPE

#: 段の番号の型。段の数は道路網の大きさの平方根ほどにしか増えない。
_LEVEL_DTYPE = np.uint16
#: 1回の上り下りでまとめて見る根の数。根ごとの重さと長さの組が、計算機が1度に読む64バイトに収まる数で、答えには効かない。
ROOTS_AT_ONCE = 64 // (2 * np.dtype(np.float32).itemsize)


@njit(cache=True, nogil=True)
def _find(to, low, high, value):
    while low < high:
        middle = (low + high) >> 1
        if to[middle] < value:
            low = middle + 1
        else:
            high = middle
    return low


@njit(cache=True, nogil=True)
def _fill(order_of, indptr, target_state, reverse_edge, turn_cost, cost, length_m, up_start, up_to, down_start, down_from, up, down, up_m, down_m):
    """遷移の費用（曲がりと、次の区間の費用）を、近道の表へ入れる。同じ道をすぐ戻る遷移は、形に無いので入れない。"""
    up[:], down[:], up_m[:], down_m[:] = np.inf, np.inf, np.inf, np.inf
    for state in range(len(order_of)):
        a = order_of[state]
        for entry in range(indptr[state], indptr[state + 1]):
            target = target_state[entry]
            b = order_of[target]
            if a < 0 or b < 0 or a == b or target == reverse_edge[state]:
                continue
            start, to, table, metres, low, high = (up_start, up_to, up, up_m, a, b) if a < b else (down_start, down_from, down, down_m, b, a)
            k = _find(to, start[low], start[low + 1], high)
            if k < start[low + 1] and to[k] == high:
                value = np.float32(turn_cost[entry] + cost[target])
                if value < table[k]:
                    table[k], metres[k] = value, length_m[target]


@njit(cache=True, nogil=True)
def _levels(to, depth):
    levels = np.empty(len(to), dtype=_LEVEL_DTYPE)
    for k in range(len(to)):
        levels[k] = depth[to[k]]
    return levels


@njit(cache=True, nogil=True, fastmath={"nnan", "nsz"})
def _customize(orders, depth, up_start, up_level, down_start, down_level, below_up, below_down, up, down, up_m, down_m):
    """順位`orders`（昇順）の近道の費用を、間に挟む低い順位から決める。`below_*`は、順位ごとの、それを上に持つ近道の位置（`_reversed`）。
    `up`・`down`は近道ごとの費用、`up_m`・`down_m`はその道の長さ。"""
    begin_up, low_up, at_up = below_up
    begin_down, low_down, at_down = below_down
    height = depth.max() + 1
    up_at, down_at = np.full(height, -1, dtype=np.int32), np.full(height, -1, dtype=np.int32)
    for order in orders:
        level = depth[order]
        for k in range(up_start[order], up_start[order + 1]):
            up_at[up_level[k]] = k
        for k in range(down_start[order], down_start[order + 1]):
            down_at[down_level[k]] = k
        # order → under → その上（上る近道）。近道は深い段から並ぶので、`order`より上は後ろにある。
        for q in range(begin_down[order], begin_down[order + 1]):
            under, first = low_down[q], at_down[q]
            for k in range(up_start[under + 1] - 1, up_start[under] - 1, -1):
                if up_level[k] >= level:
                    break
                to = up_at[up_level[k]]
                if to >= 0:
                    value = down[first] + up[k]
                    if value < up[to]:
                        up[to], up_m[to] = value, down_m[first] + up_m[k]
        # その上 → under → order（下る近道）。
        for q in range(begin_up[order], begin_up[order + 1]):
            under, last = low_up[q], at_up[q]
            for k in range(down_start[under + 1] - 1, down_start[under] - 1, -1):
                if down_level[k] >= level:
                    break
                to = down_at[down_level[k]]
                if to >= 0:
                    value = down[k] + up[last]
                    if value < down[to]:
                        down[to], down_m[to] = value, down_m[k] + up_m[last]
        for k in range(up_start[order], up_start[order + 1]):
            up_at[up_level[k]] = -1
        for k in range(down_start[order], down_start[order + 1]):
            down_at[down_level[k]] = -1


@njit(cache=True, nogil=True)
def _reversed(start, to):
    """番号ごとの行き先の一覧の逆引き: 行き先ごとの、元の番号（昇順）と一覧の位置。"""
    count = len(start) - 1
    begin = np.zeros(count + 1, dtype=np.int64)
    for value in to:
        begin[value + 1] += 1
    for order in range(count):
        begin[order + 1] += begin[order]
    free, low, at = begin.copy(), np.empty(len(to), dtype=np.int32), np.empty(len(to), dtype=np.int32)
    for order in range(count):
        for k in range(start[order], start[order + 1]):
            low[free[to[k]]], at[free[to[k]]] = order, k
            free[to[k]] += 1
    return begin, low, at


@njit(cache=True, nogil=True)
def _depths(parent):
    depth = np.zeros(len(parent), dtype=np.int64)
    for order in range(len(parent) - 1, -1, -1):
        if parent[order] >= 0:
            depth[order] = depth[parent[order]] + 1
    return depth


@njit(cache=True, nogil=True)
def _tasks(parent, limit):
    """大きさが`limit`以下の一番大きい部分木の範囲と、残り（上側）の順位。順位は部分木ごとに続き番号。"""
    size = np.ones(len(parent), dtype=np.int64)
    for order in range(len(parent)):
        if parent[order] >= 0:
            size[parent[order]] += size[order]
    subtrees, rest = [(0, 0) for _ in range(0)], [0 for _ in range(0)]
    for order in range(len(parent)):
        if size[order] > limit:
            rest.append(order)
        elif parent[order] < 0 or size[parent[order]] > limit:
            subtrees.append((order - size[order] + 1, order + 1))
    return subtrees, rest


@njit(cache=True, nogil=True)
def _reach(order, value, parent, depth, out, start, level, cost):
    """費用`value`の順位`order`から、近道だけで着ける先祖までの一番軽い費用を、段の順に`out`へ。"""
    out[:depth[order]] = np.inf
    out[depth[order]] = value
    while order >= 0:
        reached = out[depth[order]]
        if reached < np.inf:
            for k in range(start[order], start[order + 1]):
                out[level[k]] = min(out[level[k]], reached + cost[k])
        order = parent[order]


@njit(cache=True, nogil=True)
def _climb(order, parent, depth, chain):
    while order >= 0:
        chain[depth[order]] = order
        order = parent[order]


@njit(cache=True, nogil=True, fastmath={"nnan", "nsz", "reassoc"})
def _lowest_sum(a, b, count):
    best = np.float32(np.inf)
    for k in range(count):
        best = min(best, a[k] + b[k])
    return best


@njit(cache=True, nogil=True)
def _row_of(book, side, edge):
    """区間`edge`の、先祖までの費用の行（`side`は、始まりなら0、終わりなら1）。まだ無ければ作る。"""
    order_of, parent, depth_of, tables, row, rows, chains, used = book
    found = row[side, edge]
    if found >= 0:
        return found
    order, made = order_of[edge], used[0]
    if order < 0:
        return -1
    _reach(order, np.float32(0.0), parent, depth_of, rows[made], *tables[side])
    _climb(order, parent, depth_of, chains[made])
    row[side, edge], used[0] = made, made + 1
    return made


@njit(cache=True, nogil=True)
def between(book, first, last):
    """区間`first`を走り終えてから`last`を走り終えるまでの、一番軽い費用。`book`は`ShortcutRows.book`。"""
    if first == last:
        return 0.0
    order_of, parent, depth_of, tables, row, rows, chains, used = book
    if used[0] + 2 > len(rows):
        # 2つの行を取る間に忘れると、先に取った行が上書きされる。
        row[:], used[0] = -1, 0
    a, b = _row_of(book, 0, first), _row_of(book, 1, last)
    if a < 0 or b < 0:
        return np.inf
    low, high = 0, min(depth_of[order_of[first]], depth_of[order_of[last]]) + 1
    while low < high:
        middle = (low + high) >> 1
        if chains[a, middle] == chains[b, middle]:
            low = middle + 1
        else:
            high = middle
    return float(_lowest_sum(rows[a], rows[b], low))


@njit(cache=True, nogil=True)
def _climbed_from(roots, root_costs, root_metres, order_of, parent, depth, climbing):
    """区間`roots`から近道を上って着く、根とその先祖の順位（低い順）・重さ・長さ。先祖は根どうしで重なるので、1回ずつだけ上る。"""
    start, level, cost, metres = climbing
    # 今見ている順位と先祖を、段ごとに持つ。順位は部分木ごとに続き番号なので、低い順に見れば、前に見た順位の先祖でない先祖は、まだ見ていないもの。
    deepest = 0
    for root in roots:
        deepest = max(deepest, depth[order_of[root]])
    chain, orders = np.full(deepest + 1, -1, dtype=np.int64), [np.int64(0) for _ in range(0)]
    for order in np.sort(order_of[roots]):
        while order >= 0 and chain[depth[order]] != order:
            chain[depth[order]] = order
            orders.append(np.int64(order))
            order = parent[order]
    found = np.sort(np.array(orders, dtype=np.int64)) if len(orders) else np.zeros(0, dtype=np.int64)
    reached, passed = np.full(len(found), np.float32(np.inf), dtype=np.float32), np.empty(len(found), dtype=np.float32)
    for index in range(len(roots)):
        order = order_of[roots[index]]
        at = np.searchsorted(found, order) if order >= 0 else 0
        if order >= 0 and root_costs[index] < reached[at]:
            reached[at], passed[at] = root_costs[index], root_metres[index]
    # 段ごとの先祖の、`found`での番号。
    chain[:], places = -1, np.empty(len(chain), dtype=np.int64)
    for index in range(len(found)):
        up = found[index]
        while up >= 0 and chain[depth[up]] != up:
            chain[depth[up]], places[depth[up]] = up, np.searchsorted(found, up)
            up = parent[up]
        if not reached[index] < np.inf:
            continue
        for k in range(start[found[index]], start[found[index] + 1]):
            above = places[level[k]]
            if reached[index] + cost[k] < reached[above]:
                reached[above], passed[above] = reached[index] + cost[k], passed[index] + metres[k]
    return found, reached, passed


@njit(cache=True, nogil=True)
def _spread(roots, root_costs, order_of, parent, depth, climbing, falling, lightest):
    """区間`roots`（始まりの重さは`root_costs`）と、全部の区間の間の一番軽い重さを`lightest`へ。先祖へ`climbing`で上り、順位の高いほうから
    `falling`で下へ配る。"""
    reached = np.full(len(parent), np.float32(np.inf), dtype=np.float32)
    # 今見ている順位の先祖の重さ（段の順）。
    above = np.empty(depth.max() + 1, dtype=np.float32)
    orders, costs, _ = _climbed_from(roots, root_costs, root_costs, order_of, parent, depth, (*climbing, climbing[2]))
    reached[orders] = costs
    start, level, cost = falling
    for order in range(len(parent) - 1, -1, -1):
        best = reached[order]
        for k in range(start[order], start[order + 1]):
            best = min(best, above[level[k]] + cost[k])
        reached[order] = above[depth[order]] = best
    for edge in range(len(order_of)):
        lightest[edge] = reached[order_of[edge]] if order_of[edge] >= 0 else np.float32(np.inf)


@njit(cache=True, nogil=True)
def _traced(lightest, roots, root_metres, transitions, turn_cost, cost, reverse_edge, to_root, length_m, longest_m):
    """`lightest`の重さで着く道をたどった、根に1つ近い区間・長さ・根に近いものが先に来る並び。`longest_m`より長い所は着けないものにする。

    `transitions`は、区間ごとの、根に近い側の隣の範囲・隣の区間・遷移の番号（`to_root`なら並びの位置が番号なので見ない）。"""
    begin, near, entry = transitions
    count = len(lightest)
    nearer, metres = np.full(count, -1, dtype=np.int32), np.full(count, np.float32(np.nan), dtype=np.float32)
    order, size = np.empty(count, dtype=np.int32), 0
    is_root = np.zeros(count, dtype=np.bool_)
    for index in range(len(roots)):
        root = roots[index]
        if lightest[root] < np.inf and not is_root[root]:
            is_root[root], metres[root] = True, root_metres[index]
            order[size], size = root, size + 1
    chain, long = np.empty(count, dtype=np.int32), 0
    for edge in range(count):
        at = edge
        while lightest[at] < np.inf and np.isnan(metres[at]):
            best, found = np.inf, -1
            for position in range(begin[at], begin[at + 1]):
                other = near[position]
                # 丸めで、互いに相手を根に近いとする組を作らない。同じ道をすぐ戻る遷移は、表に無い。
                if lightest[other] < lightest[at] and other != reverse_edge[at]:
                    turn = np.float64(turn_cost[position if to_root else entry[position]])
                    value = lightest[other] + turn + (cost[other] if to_root else 0.0)
                    if value < best:
                        best, found = value, other
            if found < 0:
                metres[at] = np.inf
                break
            nearer[at] = found
            chain[long], long = at, long + 1
            at = found
        while long > 0:
            long -= 1
            at = chain[long]
            metres[at] = metres[nearer[at]] + length_m[nearer[at] if to_root else at]
            if metres[at] <= longest_m:
                order[size], size = at, size + 1
    for edge in range(count):
        if not metres[edge] <= longest_m:
            lightest[edge] = metres[edge] = np.float32(np.inf)
    return nearer, metres, order[:size].copy()


@njit(cache=True, nogil=True)
def _with_ancestors(edges, order_of, parent):
    kept = np.zeros(len(parent), dtype=np.bool_)
    for edge in range(len(edges)):
        if edges[edge] and order_of[edge] >= 0:
            kept[order_of[edge]] = True
    size = 0
    for order in range(len(parent)):
        if kept[order]:
            size += 1
            if parent[order] >= 0:
                kept[parent[order]] = True
    orders, above, at = np.empty(size, dtype=np.int64), np.empty(size, dtype=np.int32), np.empty(len(parent), dtype=np.int32)
    used = 0
    for order in range(len(parent) - 1, -1, -1):
        if kept[order]:
            orders[used], at[order] = order, used
            above[used] = at[parent[order]] if parent[order] >= 0 else -1
            used += 1
    return orders, above


@njit(cache=True, nogil=True)
def _cells(orders, above, depth, start, level):
    # まとまりの大きさの上限は、まとまりの数と中の区間の数が釣り合う所。
    sizes, most = np.ones(len(orders), dtype=np.int64), np.sqrt(len(orders))
    for index in range(len(orders) - 1, -1, -1):
        if above[index] >= 0:
            sizes[above[index]] += sizes[index]
    of, begins, gates = np.full(len(orders), -1, dtype=np.int32), [0], [np.int64(0) for _ in range(0)]
    for index in range(len(orders)):
        if sizes[index] > most:
            continue
        up = above[index]
        if up >= 0 and of[up] >= 0:
            of[index] = of[up]
            continue
        of[index] = len(begins) - 1
        # まとまりの一番上の区間の近道が届く先祖が、入口になる。近道は深い段から並ぶ。
        for k in range(start[orders[index]], start[orders[index] + 1]):
            while depth[orders[up]] > level[k]:
                up = above[up]
            gates.append(np.int64(up))
        begins.append(len(gates))
    return of, np.array(begins), np.array(gates)


@njit(cache=True, nogil=True)
def _wanted_above(wanted, above):
    """`wanted`とその先祖の、並びでの番号。"""
    kept = wanted.copy()
    for index in range(len(kept) - 1, -1, -1):
        if kept[index] and above[index] >= 0:
            kept[above[index]] = True
    return np.flatnonzero(kept)


@njit(cache=True, nogil=True, fastmath={"nnan", "nsz"})
def _spread_many(roots, root_costs, root_metres, lane_of, orders, places, order_of, parent, depth, climbing, falling, known, lightest, along):
    """`_spread`を、`ROOTS_AT_ONCE`個の根の組と、順位`orders`（高い順）のうち`places`番目（先祖を含む）についてまとめて行い、道の長さも出す。"""
    # 根の先祖ごとの、根の組・重さ・長さ。順位の高い順に使う。
    seeds = [(np.int64(0), np.int64(0), np.float32(0), np.float32(0)) for _ in range(0)]
    for lane in range(ROOTS_AT_ONCE):
        own = np.flatnonzero(lane_of == lane)
        found, reached, passed = _climbed_from(roots[own], root_costs[own], root_metres[own], order_of, parent, depth, climbing)
        for index in range(len(found)):
            if reached[index] < np.inf:
                seeds.append((found[index], np.int64(lane), reached[index], passed[index]))
    rank = np.argsort(np.array([-seed[0] for seed in seeds])) if len(seeds) else np.zeros(0, dtype=np.int64)
    start, level, cost, metres = falling
    # 段ごとの、前半が重さ、後半が長さ（一緒に読むので、続けて置く）。
    above, best, used = np.empty((depth[orders].max() + 1 if len(orders) else 0, 2 * ROOTS_AT_ONCE), dtype=np.float32), np.empty(2 * ROOTS_AT_ONCE, dtype=np.float32), 0
    for index in places:
        order = orders[index]
        if known[index]:
            for lane in range(ROOTS_AT_ONCE):
                above[depth[order], lane], above[depth[order], ROOTS_AT_ONCE + lane] = lightest[lane, index], along[lane, index]
            continue
        best[:] = np.inf
        while used < len(rank) and seeds[rank[used]][0] >= order:
            from_order, lane, value, passed = seeds[rank[used]]
            if from_order == order and value < best[lane]:
                best[lane], best[ROOTS_AT_ONCE + lane] = value, passed
            used += 1
        for k in range(start[order], start[order + 1]):
            top, more, long = above[level[k]], cost[k], metres[k]
            for lane in range(ROOTS_AT_ONCE):
                value = top[lane] + more
                lighter = value < best[lane]
                best[lane] = value if lighter else best[lane]
                best[ROOTS_AT_ONCE + lane] = top[ROOTS_AT_ONCE + lane] + long if lighter else best[ROOTS_AT_ONCE + lane]
        for lane in range(2 * ROOTS_AT_ONCE):
            above[depth[order], lane] = best[lane]
        for lane in range(ROOTS_AT_ONCE):
            lightest[lane, index], along[lane, index] = best[lane], best[ROOTS_AT_ONCE + lane]


@njit(cache=True, nogil=True)
def _shortcut(start, level, order, top):
    """順位`order`の近道のうち、上の端が段`top`にあるものの位置（無ければ-1）。近道は深い段から並ぶ。"""
    low, high = start[order], start[order + 1]
    while low < high:
        middle = (low + high) >> 1
        if level[middle] > top:
            low = middle + 1
        else:
            high = middle
    return low if low < start[order + 1] and level[low] == top else -1


@njit(cache=True, nogil=True)
def _climbed(chain, row, table, at, bottom):
    """`_reach`で出した重さ`row`で、段`at`の先祖へ着く近道の下の端の段を、上から順に。"""
    start, level, cost = table
    found = [at]
    while at < bottom:
        best, lower = np.inf, bottom
        for under in range(at + 1, bottom + 1):
            k = _shortcut(start, level, chain[under], at) if row[under] < np.inf else -1
            if k >= 0 and row[under] + cost[k] < best:
                best, lower = row[under] + cost[k], under
        at = lower
        found.append(at)
    return found


@njit(cache=True, nogil=True)
def _climbs(order, parent, depth, table):
    """順位`order`の、先祖までの重さと、先祖の順位（どちらも段の順）。"""
    row, chain = np.empty(depth[order] + 1, dtype=np.float32), np.empty(depth[order] + 1, dtype=np.int64)
    _reach(order, np.float32(0.0), parent, depth, row, *table)
    _climb(order, parent, depth, chain)
    return row, chain


@njit(cache=True, nogil=True)
def _way(first, last, rows, chains, depth, tables, below_up, below_down, edge_of):
    nothing = np.zeros(0, dtype=np.int64)
    up, down = tables
    best, top = np.inf, -1
    for at in range(min(len(chains[0]), len(chains[1]))):
        if chains[0][at] != chains[1][at]:
            break
        if rows[0][at] + rows[1][at] < best:
            best, top = rows[0][at] + rows[1][at], at
    if top < 0:
        return np.inf, nothing
    climbed, fallen = _climbed(chains[0], rows[0], up, top, depth[first]), _climbed(chains[1], rows[1], down, top, depth[last])
    # まだほどいていない近道（始まりと終わりの順位）。後ろから取り出す。
    hops = [(chains[1][upper], chains[1][lower]) for upper, lower in zip(fallen[:-1], fallen[1:])][::-1]
    hops += [(chains[0][lower], chains[0][upper]) for upper, lower in zip(climbed[:-1], climbed[1:])]
    found = [np.int64(0) for _ in range(0)]
    while len(hops):
        tail, head = hops.pop()
        rising = tail < head
        low, high = (tail, head) if rising else (head, tail)
        (start, level, cost), (other_start, other_level, other_cost) = (up, down) if rising else (down, up)
        whole = cost[_shortcut(start, level, low, depth[high])]
        # 間に挟む順位は、`low`を上に持つもの。
        begin, unders, position = below_down if rising else below_up
        middle, least = -1, whole
        for q in range(begin[low], begin[low + 1]):
            k = _shortcut(start, level, unders[q], depth[high]) if other_cost[position[q]] < whole else -1
            if k >= 0 and other_cost[position[q]] + cost[k] <= least:
                middle, least = unders[q], other_cost[position[q]] + cost[k]
        if middle < 0:
            found.append(edge_of[head])
        else:
            hops.append((middle, head))
            hops.append((tail, middle))
    return best, np.array(found, dtype=np.int64)


def shortcuts_within(network: RoadNetwork, rows: np.ndarray) -> dict[str, np.ndarray]:
    """取込範囲の全体で作った近道の形（`domain/shortcut_shape.py`）のうち、両端とも道路網の行`rows`の区間であるもの。欄の名前と意味は同じで、
    区間は`rows`の順、順位は残る区間だけで詰めた番号にする。"""
    whole = network.shortcut_order[rows]
    kept = np.sort(whole)
    # 残る順位の新しい番号に1を足したもの（0は残らない）。長さは道路網の全体の分だけあるが、0で始めれば、触った所の分しかメモリを使わない。
    number = np.zeros(len(network.shortcut_parent), dtype=SEARCH_INDEX_DTYPE)
    number[kept] = np.arange(1, len(kept) + 1)
    columns = {"shortcut_order": number[whole] - 1, "shortcut_parent": _parents_within(np.asarray(network.shortcut_parent), kept, number, np.zeros_like(number))}
    for way, end in (("up", "to"), ("down", "from")):
        start, other = np.asarray(getattr(network, f"shortcut_{way}_start")), getattr(network, f"shortcut_{way}_{end}")
        counts = start[kept + 1] - start[kept]
        columns[f"shortcut_{way}_start"], columns[f"shortcut_{way}_{end}"] = _among(np.asarray(other), start[kept], counts, number)
    return columns


@njit(cache=True, nogil=True)
def _parents_within(parent, kept, number, above):
    """残る順位`kept`ごとの、親をたどって最初に会う残る順位の新しい番号（無ければ-1）。`above`は0で始まる順位ごとの置き場で、たどった残らない順位の
    答え（番号に2を足したもの）を覚える。残る順位の先祖だけをたどる。"""
    found = np.empty(len(kept), dtype=np.int32)
    for index in range(len(kept)):
        at = parent[kept[index]]
        while at >= 0 and number[at] == 0 and above[at] == 0:
            at = parent[at]
        answer = 1 if at < 0 else number[at] + 1 if number[at] > 0 else above[at]
        found[index] = answer - 2
        at = parent[kept[index]]
        while at >= 0 and number[at] == 0 and above[at] == 0:
            above[at], at = answer, parent[at]
    return found


@njit(cache=True, nogil=True)
def _among(other, first, counts, number):
    """残る順位ごとの近道のうち、相手も残るものの範囲と、相手の新しい順位。"""
    start, inside, size = np.zeros(len(first) + 1, dtype=np.int64), np.empty(counts.sum(), dtype=np.int32), 0
    for order in range(len(first)):
        for k in range(first[order], first[order] + counts[order]):
            if number[other[k]] > 0:
                inside[size], size = number[other[k]] - 1, size + 1
        start[order + 1] = size
    return start, inside[:size].copy()


@dataclass(frozen=True)
class Reach:
    """1か所（根）と、ほかの全部の区間の間の一番軽い道。値は区間の順。"""

    cost: np.ndarray
    metres: np.ndarray
    #: 根に1つ近い区間（根は-1）。
    nearer: np.ndarray
    #: 着ける区間。`nearer`が必ず先に来る。
    order: np.ndarray


class ShortcutCosts:
    """1回の検索の費用を入れた近道の表。"""

    def __init__(self, shape: Mapping[str, np.ndarray], costs: RoadCosts, pool: ThreadPoolExecutor, workers: int):
        """`shape`は`shortcut_shape.py: shortcut_columns`の欄、`costs`は刻みが1つのもの（`RoadCosts.unchanging`）、`workers`は`pool`が並べて動かす
        仕事の数。同じ道をすぐ戻る遷移は、形に無いので通れないものとする。"""
        self.costs = costs
        self.order_of = shape["shortcut_order"].astype(np.int64)
        self.parent = shape["shortcut_parent"].astype(np.int64)
        up_start, up_to = shape["shortcut_up_start"].astype(np.int64), shape["shortcut_up_to"].astype(SEARCH_INDEX_DTYPE, copy=False)
        down_start, down_from = shape["shortcut_down_start"].astype(np.int64), shape["shortcut_down_from"].astype(SEARCH_INDEX_DTYPE, copy=False)
        self.depth_of = _depths(self.parent)
        # 近道の上の端は必ず先祖なので、根から数えた段だけで決まる。段で引けば、計算の間に読む表が小さく済む。
        ends = (up_start, up_to), (down_start, down_from)
        levels = tuple(pool.map(lambda way: _levels(way[1], self.depth_of), ends))
        up, down, up_m, down_m = (np.empty(len(to), dtype=np.float32) for _, to in (*ends, *ends))
        filled = pool.submit(_fill, self.order_of, costs.indptr, costs.target_state, costs.reverse_edge, costs.turn_cost[0], costs.cost[0],
                             costs.length_m, *ends[0], *ends[1], up, down, up_m, down_m)
        below_up, below_down, arriving = pool.map(_reversed, *zip(*ends, (costs.indptr, costs.target_state), strict=True))
        filled.result()
        subtrees, rest = _tasks(self.parent, len(self.parent) // workers)

        def customize(orders: np.ndarray) -> None:
            _customize(orders, self.depth_of, up_start, levels[0], down_start, levels[1], below_up, below_down, up, down, up_m, down_m)

        # 部分木どうしは互いに関わらないので並べて決め、上側の残りはそのあとで決める。
        list(pool.map(customize, [np.arange(*tree) for tree in subtrees]))
        customize(np.array(rest, dtype=np.int64))
        self.tables = (up_start, levels[0], up), (down_start, levels[1], down)
        #: 上る近道と下る近道の長さ（m）。
        self.metres = up_m, down_m
        #: 表の値の、丸めによるずれの割合。単精度の足し算を、段の数まで重ねる。
        self.rounding = float((self.depth_of.max() + 1) * np.finfo(np.float32).eps)
        self._below = below_up, below_down
        self._edge_of = np.full(len(self.parent), -1, dtype=np.int64)
        known = self.order_of >= 0
        self._edge_of[self.order_of[known]] = np.flatnonzero(known)
        self._onward = costs.indptr, costs.target_state, np.zeros(0, dtype=np.int32)
        #: 区間ごとの、入ってくる遷移の範囲・前の区間・遷移の番号。
        self.arriving = arriving

    def reach(self, roots: np.ndarray, root_costs: np.ndarray, root_metres: np.ndarray, longest_m: float, *, to_root: bool) -> Reach:
        """区間`roots`を走り終えた所から各区間を走り終えるまで。`to_root`なら逆に、各区間を走り終えた所から`roots`を走り終えるまで。
        `root_costs`・`root_metres`は、根の分として足す重さと長さ。`longest_m`より長い道は入れない。"""
        falling, climbing = self.tables[::-1] if not to_root else self.tables
        lightest = np.empty(len(self.order_of), dtype=np.float32)
        _spread(roots, np.asarray(root_costs, dtype=np.float32), self.order_of, self.parent, self.depth_of, climbing, falling, lightest)
        costs = self.costs
        nearer, metres, order = _traced(lightest, roots, root_metres, self._onward if to_root else self.arriving, costs.turn_cost[0],
                                        costs.cost[0], costs.reverse_edge, to_root, costs.length_m, longest_m)
        return Reach(lightest, metres, nearer, order)

    def around(self, edges: np.ndarray) -> "Around":
        """区間`edges`（区間ごとの真偽）とその先祖だけを見る範囲。`spread`へ渡す。"""
        orders, above = _with_ancestors(edges, self.order_of, self.parent)
        return Around(orders, above, self._edge_of[orders])

    def cells(self, around: "Around") -> "Cells":
        """範囲`around`を、外からは決まった入口を通らないと着けない、区間のまとまりに分けたもの。"""
        start, level = self.tables[0][:2]
        return Cells(*_cells(around.orders, around.above, self.depth_of, start, level))

    def spread(self, roots: list[tuple[np.ndarray, np.ndarray, np.ndarray]], around: "Around", wanted: np.ndarray, *,
               to_root: bool, settled: tuple[np.ndarray, tuple[np.ndarray, np.ndarray]] | None = None) -> tuple[np.ndarray, np.ndarray]:
        """根（区間・足す重さ・足す長さ）の組`roots`（`ROOTS_AT_ONCE`個まで）ごとの、範囲`around`の並びの区間との間の一番軽い道の重さと
        長さ。`wanted`（並びの順の真偽）でない区間は、着けない（無限大）としてよい。`settled`は、もう
        分かっている区間（並びの順の真偽。先祖を含む）と、その重さと長さ。向きは`reach`と同じ。"""
        sides = (1, 0) if to_root else (0, 1)
        climbing, falling = ((*self.tables[side], self.metres[side]) for side in sides)
        lane = np.repeat(np.arange(len(roots)), [len(edges) for edges, _, _ in roots])
        edges, costs, metres = (np.concatenate(some) for some in zip(*roots, strict=True))
        lightest, along = (np.full((ROOTS_AT_ONCE, len(around.orders)), np.inf, dtype=np.float32) for _ in range(2))
        known = np.zeros(len(around.orders), dtype=np.bool_)
        if settled is not None:
            known, (lightest[:, known], along[:, known]) = settled[0], settled[1]
        _spread_many(np.asarray(edges, dtype=np.int64), np.asarray(costs, dtype=np.float32), np.asarray(metres, dtype=np.float32), lane, around.orders, _wanted_above(wanted, around.above),
                     self.order_of, self.parent, self.depth_of, climbing, falling, known, lightest, along)
        return lightest, along

    def way(self, first: int, last: int, climbs: dict[tuple[int, int], tuple[np.ndarray, np.ndarray]]) -> tuple[float, np.ndarray]:
        """区間`first`を走り終えてから`last`を走り終えるまでの一番軽い道の、重さと区間（`last`を含む）。無ければ無限大と空。`climbs`は、続けて呼ぶ間に
        使い回す、区間の先祖までの重さ。"""
        if first == last:
            return 0.0, np.zeros(0, dtype=np.int64)
        ends = int(self.order_of[first]), int(self.order_of[last])
        if min(ends) < 0:
            return np.inf, np.zeros(0, dtype=np.int64)
        for side, order in enumerate(ends):
            if (side, order) not in climbs:
                climbs[side, order] = _climbs(order, self.parent, self.depth_of, self.tables[side])
        rows, chains = zip(climbs[0, ends[0]], climbs[1, ends[1]], strict=True)
        return _way(*ends, rows, chains, self.depth_of, self.tables, *self._below, self._edge_of)


@dataclass(frozen=True)
class Around:
    """探す範囲の区間と、その先祖。順位の高い順。"""

    orders: np.ndarray
    #: 親の、この並びでの番号（無ければ-1）。
    above: np.ndarray
    #: 並びの順の区間の番号（区間の無い順位は-1）。
    edges: np.ndarray

    def only(self, kept: np.ndarray) -> "Around":
        """`kept`（並びの順の真偽。先祖を含む）だけの範囲。"""
        at = np.append(np.cumsum(kept) - 1, -1)
        return Around(self.orders[kept], at[self.above[kept]].astype(np.int32), self.edges[kept])


@dataclass(frozen=True)
class Cells:
    """範囲の中の、区間のまとまり。まとまりの外から中へも、中から外へも、必ず入口のどれかを通る。"""

    #: 並びの順の、入るまとまりの番号（どれにも入らなければ-1。入口はどれも入らない）。
    of: np.ndarray
    #: まとまりごとの入口（並びでの番号）の、`gates`の中の始まり。
    start: np.ndarray
    gates: np.ndarray


class ShortcutRows:
    """区間ごとの、先祖までの費用の置き場。同じ区間はルートをまたいで使い回し、一杯になったら全部忘れる。並べて使う時は、1つの仕事に1つ持つ。"""

    def __init__(self, costs: ShortcutCosts, capacity: int):
        """`capacity`は持つ行の数（2以上）。"""
        self.costs, depth = costs, int(costs.depth_of.max()) + 1
        self.book = (costs.order_of, costs.parent, costs.depth_of, costs.tables,
                     np.full((2, len(costs.order_of)), -1, dtype=np.int32),
                     np.empty((capacity, depth), dtype=np.float32), np.empty((capacity, depth), dtype=np.int32), np.zeros(1, dtype=np.int64))
