"""近道の表の形: 道路網のつながりだけで決まる、有向の区間の順位と、順位を挟んだ近道の一覧。

近道は、間の区間の順位がどれも両端より低い道を1本にまとめたもの。どの2区間の間の一番軽い道も、順位を上る近道の列と下る近道の列で
表せる（Customizable Contraction Hierarchies。Dibbelt・Strasser・Wagner 2016）。形は費用に依らないので、道路網の配列と一緒に取込範囲の
全体で1回だけ作り、生成のたびに探索範囲の分を切り出して費用を入れる（`domain/shortcut_costs.py`）。

順位は、道路網を少ない区間で2つに切ることを繰り返して決める（切った区間ほど上。Inertial Flow。Schild・Sommer 2015）。
"""
import numpy as np
from numba import njit
from app.domain.search_graph import SEARCH_INDEX_DTYPE, build_lazy_road_graph, kept_rows, range_members, reverse_edge_indices, reversed_rows, row_starts

#: 切り口を探すとき、並べた点の両端のこの割合ずつを、必ず別の側に置く。
_FIXED_SHARE = 0.25
#: 点を並べて切り口を探す向き（x・y の係数）。
_DIRECTIONS = ((1.0, 0.0), (0.0, 1.0), (1.0, 1.0), (1.0, -1.0))


def shortcut_columns(
    edge_from: np.ndarray, edge_to: np.ndarray, road_key: np.ndarray, node_x: np.ndarray, node_y: np.ndarray,
) -> dict[str, np.ndarray]:
    """区間の両端・道の番号（`domain/search_graph.py: reverse_edge_indices`）・点の位置から、道路網の近道の欄（`domain/road_network.py: RoadNetwork`の`shortcut_*`）を作る。"""
    graph = build_lazy_road_graph(edge_from, edge_to, len(node_x))
    tail, head, reverse = graph.edge_from, graph.edge_to, reverse_edge_indices(graph, road_key).astype(np.int64)
    order = np.empty(len(tail), dtype=np.int64)
    order[np.argsort(_separator_rank(tail, head, reverse, node_x, node_y), kind="stable")] = np.arange(len(tail))
    source, target = _transitions(tail, head, reverse, len(node_x), order)
    # 部分木の順位を続き番号にする。形は変わらず、離れた場所どうしの計算を番号の範囲で分けられる。
    postorder = _postorder(_filled(*_joined_above(source, target, len(tail)))[2])
    order, source, target = postorder[order], postorder[source], postorder[target]
    start, to, parent = _filled(*_joined_above(source, target, len(tail)))
    rising = source < target
    goes_up, goes_down = np.zeros(len(to), dtype=np.bool_), np.zeros(len(to), dtype=np.bool_)
    at = shortcut_positions(start, to, np.minimum(source, target), np.maximum(source, target))
    goes_up[at[rising]] = True
    goes_down[at[~rising]] = True
    _spread_directions(start, to, *reversed_rows(start, to), goes_up, goes_down)
    order_of_row = np.full(len(edge_from), -1, dtype=SEARCH_INDEX_DTYPE)
    order_of_row[graph.edge_rows] = order
    up_start, up_to = kept_rows(start, to, goes_up)
    down_start, down_from = kept_rows(start, to, goes_down)
    return {"shortcut_order": order_of_row, "shortcut_parent": parent.astype(SEARCH_INDEX_DTYPE), "shortcut_up_start": up_start,
            "shortcut_up_to": up_to, "shortcut_down_start": down_start, "shortcut_down_from": down_from}


def _transitions(tail: np.ndarray, head: np.ndarray, reverse: np.ndarray, node_count: int, order: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """同じ道をすぐ戻らない遷移（順位の組）。区間は始点の順に並ぶ。"""
    leaving = row_starts(tail, node_count)
    before, after = range_members(leaving[head], leaving[head + 1] - leaving[head])
    kept = (after != reverse[before]) & (after != before)
    return order[before[kept]], order[after[kept]]


# --- 順位 ---


def _separator_rank(tail: np.ndarray, head: np.ndarray, reverse: np.ndarray, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    """区間ごとの、切り口の順位（大きいほど上）。分かれ道の無い道は1本にまとめて切り、その最後の区間だけが順位を持つ
    （途中の区間は0で、一番下に置く）。"""
    node_count = len(x)
    # 向きを除いた道。行きと帰りの両方があれば、番号の若いほうが代表する。
    roads = np.flatnonzero((reverse < 0) | (np.arange(len(tail)) <= reverse))
    road_of = np.full(len(tail), -1, dtype=np.int64)
    road_of[roads] = np.arange(len(roads))
    both = reverse[roads] >= 0
    road_of[reverse[roads][both]] = np.flatnonzero(both)
    ends = np.concatenate([tail[roads], head[roads]])
    degree = np.bincount(ends, minlength=node_count)
    street_of = _streets(tail[roads], head[roads], degree, row_starts(ends, node_count),
                         np.argsort(ends, kind="stable") % len(roads))
    # 両端が分かれ道の道だけを切る（分かれ道の無い輪は、切らずに一番下へ置く）。
    street_of_end = np.concatenate([street_of, street_of])
    at_joint = degree[ends] != 2
    by_street = np.argsort(street_of_end[at_joint], kind="stable")
    street, joint = street_of_end[at_joint][by_street], ends[at_joint][by_street]
    whole = np.bincount(street, minlength=int(street_of.max(initial=-1)) + 1) == 2
    joint, street = joint[whole[street]].reshape(-1, 2), street[whole[street]][::2]
    joints = np.unique(joint)
    number = np.full(node_count, -1, dtype=np.int64)
    number[joints] = np.arange(len(joints))
    one, other, count = number[joint[:, 0]], number[joint[:, 1]], len(street)
    # 切る網の辺は、道ごとに行き（one→other）と帰り。
    leaving, arriving = np.concatenate([one, other]), np.concatenate([other, one])
    by_tail = np.argsort(leaving, kind="stable")
    place = np.empty(2 * count, dtype=np.int64)
    place[by_tail] = np.arange(2 * count)
    rank = np.empty(2 * count, dtype=np.int64)
    rank[by_tail] = _dissected(
        arriving[by_tail], row_starts(leaving, len(joints)),
        place[(by_tail + count) % (2 * count)] if count else by_tail, x[joints].astype(np.float64), y[joints].astype(np.float64))
    line = np.full(len(whole), -1, dtype=np.int64)
    line[street] = np.arange(count)
    line_of_edge, end = line[street_of[road_of]], number[head]
    last = np.flatnonzero((line_of_edge >= 0) & (end >= 0))
    ranks = np.zeros(len(tail), dtype=np.int64)
    backwards = end[last] != other[line_of_edge[last]]
    ranks[last] = rank[line_of_edge[last] + backwards * count] + 1
    return ranks


@njit(cache=True, nogil=True)
def _streets(tail: np.ndarray, head: np.ndarray, degree: np.ndarray, start: np.ndarray, road_at: np.ndarray) -> np.ndarray:
    """道ごとの、分かれ道の無い点でつながる道をまとめた番号。"""
    street = np.full(len(tail), -1, dtype=np.int64)
    count = 0
    for first in range(len(tail)):
        if street[first] >= 0:
            continue
        street[first] = count
        for node in (tail[first], head[first]):
            road = first
            while degree[node] == 2:
                following = road_at[start[node]] if road_at[start[node]] != road else road_at[start[node] + 1]
                if street[following] >= 0:
                    break
                street[following] = count
                node = head[following] if tail[following] == node else tail[following]
                road = following
        count += 1
    return street


@njit(cache=True, nogil=True)
def _dissected(head: np.ndarray, start: np.ndarray, reverse: np.ndarray, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    """網を2つに切ることを繰り返した、辺ごとの順位。切った辺は、切り分けた両側のどの辺よりも上に置く。"""
    node_count = len(x)
    nodes = np.arange(node_count)
    # いま同じ塊にある点は同じ番号を持つ。
    part = np.zeros(node_count, dtype=np.int64)
    parts = 1
    rank = np.full(len(head), -1, dtype=np.int64)
    flow = np.zeros(len(head), dtype=np.int8)
    level, entry, queue, path_node, path_edge = np.empty((5, node_count + 1), dtype=np.int64)
    kind, side, best_side = np.zeros((3, node_count), dtype=np.int8)
    stack = [(0, node_count, 0, len(head))]
    while len(stack):
        low, high, rank_low, rank_high = stack.pop()
        count = high - low
        if count <= 1 or rank_high <= rank_low:
            continue
        members = nodes[low:high].copy()
        me = part[members[0]]
        fixed = max(1, int(count * _FIXED_SHARE))
        best = np.inf
        for along_x, along_y in _DIRECTIONS:
            line = members[np.argsort(along_x * x[members] + along_y * y[members])]
            for k in range(count):
                kind[line[k]] = 1 if k < fixed else 2 if k >= count - fixed else 0
                for edge in range(start[line[k]], start[line[k] + 1]):
                    flow[edge] = 0
            cut = _cut_size(line, fixed, best * (count // 2), me, part, head, start, reverse, kind, flow, level, entry, queue, path_node, path_edge)
            if cut < 0:
                continue
            left = _near_side(line, fixed, me, part, head, start, reverse, flow, level, queue, side)
            score = max(cut, 0.5) / min(left, count - left)
            if score < best:
                best = score
                for node in members:
                    best_side[node] = side[node]
        middle = low
        for node in members:
            if best_side[node]:
                nodes[middle] = node
                middle += 1
        at = middle
        for node in members:
            if not best_side[node]:
                nodes[at] = node
                at += 1
        cuts = left_edges = 0
        for node in members:
            for edge in range(start[node], start[node + 1]):
                if part[head[edge]] != me or rank[edge] >= 0:
                    continue
                if best_side[node] != best_side[head[edge]]:
                    cuts += 1
                elif best_side[node]:
                    left_edges += 1
        outward, inward = rank_high - cuts, rank_high - cuts // 2
        for node in members:
            for edge in range(start[node], start[node + 1]):
                if part[head[edge]] != me or rank[edge] >= 0 or best_side[node] == best_side[head[edge]]:
                    continue
                if best_side[node]:
                    rank[edge] = outward
                    outward += 1
                else:
                    rank[edge] = inward
                    inward += 1
        for k in range(middle, high):
            part[nodes[k]] = parts
        parts += 1
        stack.append((low, middle, rank_low, rank_low + left_edges))
        stack.append((middle, high, rank_low + left_edges, rank_high - cuts))
    return rank


@njit(cache=True, nogil=True)
def _cut_size(
    line: np.ndarray, fixed: int, give_up: float, me: int, part: np.ndarray, head: np.ndarray, start: np.ndarray, reverse: np.ndarray,
    kind: np.ndarray, flow: np.ndarray, level: np.ndarray, entry: np.ndarray, queue: np.ndarray, path_node: np.ndarray,
    path_edge: np.ndarray,
) -> int:
    """並べた点の両端を分ける、一番少ない辺の数（Dinicの最大流）。`give_up`以上と分かれば-1。`flow`に流れを残す。

    数点の小さな網を数十万回切るので、1回ごとに呼ぶ手間の掛かるscipyの`maximum_flow`は使わない。"""
    total = 0
    while True:
        for node in line:
            level[node] = -1
        size = fixed
        for k in range(fixed):
            level[line[k]] = 0
            queue[k] = line[k]
        reached = False
        at = 0
        while at < size:
            node = queue[at]
            at += 1
            if kind[node] == 2:
                reached = True
                continue
            for edge in range(start[node], start[node + 1]):
                other = head[edge]
                if part[other] == me and level[other] < 0 and flow[edge] < 1:
                    level[other] = level[node] + 1
                    queue[size] = other
                    size += 1
        if not reached:
            return total
        for node in line:
            entry[node] = start[node]
        for k in range(fixed):
            while True:
                depth = 0
                path_node[0] = line[k]
                while depth >= 0:
                    node = path_node[depth]
                    if kind[node] == 2:
                        break
                    while entry[node] < start[node + 1]:
                        edge = entry[node]
                        if part[head[edge]] == me and flow[edge] < 1 and level[head[edge]] == level[node] + 1:
                            break
                        entry[node] += 1
                    if entry[node] < start[node + 1]:
                        path_edge[depth] = entry[node]
                        depth += 1
                        path_node[depth] = head[entry[node]]
                    else:
                        depth -= 1
                        if depth >= 0:
                            entry[path_node[depth]] += 1
                if depth < 0:
                    break
                for step in range(depth):
                    flow[path_edge[step]] += 1
                    flow[reverse[path_edge[step]]] -= 1
                total += 1
        if total >= give_up:
            return -1


@njit(cache=True, nogil=True)
def _near_side(
    line: np.ndarray, fixed: int, me: int, part: np.ndarray, head: np.ndarray, start: np.ndarray, reverse: np.ndarray, flow: np.ndarray,
    level: np.ndarray, queue: np.ndarray, side: np.ndarray,
) -> int:
    """流れを止める切り口の手前側の点に`side`を立て、その数を返す。手前からと奥からの2つの切り口のうち、2つの側の大きさが近いほう。"""
    count = len(line)
    near = 0
    for node in line:
        side[node] = level[node] >= 0
        near += side[node]
        level[node] = -1
    size = 0
    for k in range(count - fixed, count):
        level[line[k]] = 0
        queue[size] = line[k]
        size += 1
    at = 0
    while at < size:
        node = queue[at]
        at += 1
        for edge in range(start[node], start[node + 1]):
            other = head[edge]
            if part[other] == me and level[other] < 0 and flow[reverse[edge]] < 1:
                level[other] = 0
                queue[size] = other
                size += 1
    if min(size, count - size) > min(near, count - near):
        for node in line:
            side[node] = level[node] < 0
        near = count - size
    return near


# --- 近道 ---


def _joined_above(source: np.ndarray, target: np.ndarray, count: int) -> tuple[np.ndarray, np.ndarray]:
    """遷移（順位の組）を、低いほうの順位ごとに高いほうを並べた表にする。"""
    low = np.minimum(source, target)
    return row_starts(low, count), np.maximum(source, target)[np.argsort(low, kind="stable")].astype(SEARCH_INDEX_DTYPE)


@njit(cache=True, nogil=True)
def _filled(given: np.ndarray, neighbor: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """向きを除いた近道の全部（低いほうの順位ごとの範囲・昇順の高いほう）と、親。`given`・`neighbor`は`_joined_above`の表。

    ある順位の近道は、そこを親とする順位の近道のうち、自分より上のものを全部引き継ぐ。"""
    count = len(given) - 1
    room = 8 * len(neighbor) + 1000
    to = np.empty(room, dtype=SEARCH_INDEX_DTYPE)
    start = np.zeros(count + 1, dtype=np.int64)
    parent, first_child, next_child, seen = np.full((4, count), -1, dtype=np.int64)
    size = 0
    for order in range(count):
        start[order] = size
        seen[order] = order
        need = given[order + 1] - given[order]
        child = first_child[order]
        while child >= 0:
            need += start[child + 1] - start[child]
            child = next_child[child]
        if size + need > room:
            room = int((size + need) * 1.5)
            grown = np.empty(room, dtype=SEARCH_INDEX_DTYPE)
            grown[:size] = to[:size]
            to = grown
        for k in range(given[order], given[order + 1]):
            if seen[neighbor[k]] != order:
                seen[neighbor[k]] = order
                to[size] = neighbor[k]
                size += 1
        child = first_child[order]
        while child >= 0:
            for k in range(start[child], start[child + 1]):
                if seen[to[k]] != order:
                    seen[to[k]] = order
                    to[size] = to[k]
                    size += 1
            child = next_child[child]
        if size > start[order]:
            to[start[order]:size].sort()
            above = to[start[order]]
            parent[order] = above
            next_child[order] = first_child[above]
            first_child[above] = order
    start[count] = size
    return start, to[:size].copy(), parent


@njit(cache=True, nogil=True)
def _postorder(parent: np.ndarray) -> np.ndarray:
    """親の木を、部分木ごとに続き番号になるように、子を先に数えた番号（どの親も子より大きい番号を持つ木を渡す）。"""
    count = len(parent)
    size = np.ones(count, dtype=np.int64)
    for order in range(count):
        if parent[order] >= 0:
            size[parent[order]] += size[order]
    # 順位ごとの、まだ子へ配っていない番号の上端。最後の1つは親の無い順位の分。
    free = np.empty(count + 1, dtype=np.int64)
    free[count] = count
    number = np.empty(count, dtype=np.int64)
    for order in range(count - 1, -1, -1):
        number[order] = free[order] = free[parent[order]] - 1
        free[parent[order]] -= size[order]
    return number


@njit(cache=True, nogil=True)
def shortcut_positions(start: np.ndarray, to: np.ndarray, low: np.ndarray, high: np.ndarray) -> np.ndarray:
    """（低いほう・高いほう）の組ごとの、近道の一覧での位置。一覧にある組だけを渡す。"""
    found = np.empty(len(low), dtype=np.int64)
    for k in range(len(low)):
        a, b = start[low[k]], start[low[k] + 1]
        while a < b:
            middle = (a + b) // 2
            if to[middle] < high[k]:
                a = middle + 1
            else:
                b = middle
        found[k] = a
    return found


@njit(cache=True, nogil=True)
def _spread_directions(
    start: np.ndarray, to: np.ndarray, begin: np.ndarray, low: np.ndarray, position: np.ndarray, goes_up: np.ndarray, goes_down: np.ndarray,
) -> None:
    """近道ごとに、上る向き・下る向きに進む道がありうるかを、下から順に広げる。"""
    count = len(start) - 1
    shortcut = np.zeros(count, dtype=np.int64)
    for order in range(count):
        for k in range(start[order], start[order + 1]):
            shortcut[to[k]] = k
        for q in range(begin[order], begin[order + 1]):
            under, here = low[q], position[q]
            for k in range(here + 1, start[under + 1]):
                joined = shortcut[to[k]]
                goes_up[joined] |= goes_down[here] and goes_up[k]
                goes_down[joined] |= goes_up[here] and goes_down[k]
