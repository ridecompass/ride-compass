"""`app/domain/turn_structure.py`——ターンの遷移と秒・案内する曲がりの組み立て。

ここで見ないもの:
- 較正値そのものの妥当性（左折が何秒か） → `domain/tuning.py`側。較正値をターンの費用へ詰める
  `turn_cost`は判断を持たないので単体では見ない（`test_route_generation_behavior.py`が通す）
- 遷移を使った探索 → `test_routing.py`
"""
import dataclasses

import numpy as np
import pytest

from app.domain import traffic, turn_structure
from app.domain.road_network_build import node_max_ranks
from tests.search_graph_world import (
    ONE_WAY_EDGES,
    ONE_WAY_NODES,
    PLUS_EDGES,
    PLUS_NODES,
    TURN_SPEC,
    build_all,
    lazy_of,
    make_graph,
    state_index,
)


def transitions(lazy, structure):
    """`(遷移元edge_id, 遷移先edge_id) -> (曲がりの種類, ターンの秒数, 探索の重みの秒数)`。`structure`は`TURN_SPEC`で組んだもの。"""
    search = turn_structure.turn_search_seconds(structure, TURN_SPEC)
    out = {}
    for source in range(structure.state_count):
        for entry in range(int(structure.indptr[source]), int(structure.indptr[source + 1])):
            target = int(structure.target_state[entry])
            out[(lazy.edge_ids[source], lazy.edge_ids[target])] = (
                turn_structure.TurnKind(int(structure.turn_kind[entry])), float(structure.turn_seconds[entry]),
                float(search[entry]))
    return out


def transition_seconds(lazy, structure):
    return {pair: seconds for pair, (_kind, seconds, _search) in transitions(lazy, structure).items()}


def transition_search_seconds(lazy, structure):
    return {pair: search for pair, (_kind, _seconds, search) in transitions(lazy, structure).items()}


def wait(signal, size, standing, movement):
    """`TURN_SPEC`の待ちの表の升の、1回あたりの時間。"""
    return TURN_SPEC.waits[(signal, size, standing, movement)].expected_seconds


def rank_array(lazy, by_edge_id):
    return np.array([by_edge_id[edge_id] for edge_id in lazy.edge_ids], dtype=np.int64)

# --- build_turn_expanded_structure ---


def test_an_edge_whose_shape_gives_no_bearing_is_measured_from_its_end_nodes():
    """曲がりを測る端のそばの向きは、形から決まる区間はその向き、決まらない区間は両端のノードから見た向き（道路網の配列と
    同じ決まり）。"""
    graph = make_graph(
        {"a": (35.0, 139.0), "b": (35.0, 139.01)},
        {"stored": ("a", "b", 100.0, 123.0), "derived": ("b", "a", 100.0, None)},
    )
    lazy, _, structure = build_all(graph)

    bearings = dict(zip(lazy.edge_ids, structure.start_bearing_deg.tolist()))
    assert bearings["stored"] == pytest.approx(123.0)
    assert bearings["derived"] == pytest.approx(270.0, abs=1.0)



# 十字路の各区間を、Cから離れた側で60度向きを変える折れ線にしたもの。Cのそばの向きは`PLUS_EDGES`と同じ。
CURVED_PLUS_EDGES = {
    edge_id: (tail, head, distance_m, (bearing + 60.0, bearing) if head == "C" else (bearing, bearing - 60.0))
    for edge_id, (tail, head, distance_m, bearing) in PLUS_EDGES.items()
}


@pytest.mark.parametrize("edges", [PLUS_EDGES, CURVED_PLUS_EDGES])
def test_turn_transitions_lead_to_every_outgoing_edge_and_classify_the_turn(edges):
    """状態eの遷移先は「eの終点Nodeから出る全区間」。Uターンも禁止せず遷移として持つ
    （袋小路からの折り返しに要る）。

    方位差の符号で左右を分け、直進とみなす幅の内側は0秒、始点へ戻る遷移はUターン。向きは交差点の
    そばで測るので、区間が交差点から離れた所で曲がっていても分け方は変わらない（区間の端から端の向きで
    測ると、交差点の直進が曲がりに・曲がりが直進に見える）。

    Uターンの秒は選ばせないための罰で、実際に失う時間ではないので、探索の重みにだけ入り、予想の所要時間には入らない
    （入れると、行き止まりから折り返す候補の所要時間と到着の予想が罰の分だけ延びる）。左右の曲がりの待ちは両方に入る。
    """
    graph = make_graph(PLUS_NODES, edges)
    lazy, _, structure = build_all(graph, spec=TURN_SPEC)
    from_west = {target: turn for (source, target), turn in transitions(lazy, structure).items() if source == "WC"}
    left, right = TURN_SPEC.slow_left.expected_seconds, TURN_SPEC.slow_right.expected_seconds
    assert from_west == {
        "CE": (turn_structure.TurnKind.STRAIGHT, 0.0, 0.0),
        "CN": (turn_structure.TurnKind.LEFT, pytest.approx(left), pytest.approx(left)),
        "CS": (turn_structure.TurnKind.RIGHT, pytest.approx(right), pytest.approx(right)),
        "CW": (turn_structure.TurnKind.UTURN, 0.0, pytest.approx(TURN_SPEC.uturn.expected_seconds)),
    }


# 角 A-B-C で B が直角に曲がる（B に分かれ道は無い）。
BEND_NODES = {"A": (35.0, 138.99), "B": (35.0, 139.0), "C": (35.01, 139.0)}
BEND_EDGES = {
    "AB": ("A", "B", 100.0, 90.0),
    "BA": ("B", "A", 100.0, 270.0),
    "BC": ("B", "C", 100.0, 0.0),
    "CB": ("C", "B", 100.0, 180.0),
}


# Y字。南から北向き（方位0）でYへ入り、左の枝と右の枝がどちらも直進とみなす幅の内側で分かれる。
Y_NODES = {"S": (34.99, 139.0), "Y": (35.0, 139.0), "L": (35.01, 138.998), "R": (35.01, 139.002)}


def y_fork_edges(left_deg, right_deg):
    """左の枝を方位`left_deg`、右の枝を方位`right_deg`でYから出すY字の区間。"""
    return {
        "SY": ("S", "Y", 100.0, 0.0),
        "YS": ("Y", "S", 100.0, 180.0),
        "YL": ("Y", "L", 100.0, left_deg),
        "LY": ("L", "Y", 100.0, (left_deg + 180.0) % 360.0),
        "YR": ("Y", "R", 100.0, right_deg),
        "RY": ("R", "Y", 100.0, (right_deg + 180.0) % 360.0),
    }


@pytest.mark.parametrize(
    ("nodes", "edges", "route", "expected"),
    [
        # 十字路の曲がりは案内し、直進は案内しない。曲がりの分け方は遷移の分類のテストが見る。
        (PLUS_NODES, PLUS_EDGES, ["WC", "CN"], [(1, turn_structure.TurnKind.LEFT)]),
        (PLUS_NODES, PLUS_EDGES, ["WC", "CE"], []),
        # 分かれ道の無い角では、道なりに曲がるだけなので案内しない。
        (BEND_NODES, BEND_EDGES, ["AB", "BC"], []),
        # 浅いY字では、よりまっすぐに近い枝が別にある方へ進むときだけ、その向きで案内する。
        (Y_NODES, y_fork_edges(340.0, 10.0), ["SY", "YL"], [(1, turn_structure.TurnKind.LEFT)]),
        (Y_NODES, y_fork_edges(340.0, 10.0), ["SY", "YR"], []),
        (Y_NODES, y_fork_edges(350.0, 20.0), ["SY", "YR"], [(1, turn_structure.TurnKind.RIGHT)]),
    ],
)
def test_turns_along_a_path_are_the_turns_at_a_branch(nodes, edges, route, expected):
    """案内する曲がりは、3本以上の道が集まる点（分かれ道）での、直進でない遷移と、
    よりまっすぐに近い道を外れて進む遷移。分かれ道の無い角で案内すると、道なりに進むだけの所で「曲がる」と
    言ってしまい、浅いY字で道なりでない方へ入る所で案内しないと、道なりの方へ進んでしまう。"""
    graph = make_graph(nodes, edges)
    lazy, _, structure = build_all(graph, spec=TURN_SPEC)
    index = state_index(lazy)

    turns = turn_structure.turns_along(structure, structure.entries_along([index[edge_id] for edge_id in route]))

    assert [(turn.index, turn.kind) for turn in turns] == expected


# 「そもそも待ちの要る階級か」の境目（`domain/traffic.py`が決める）。
MAJOR = traffic.MAJOR_CROSSING_MIN_RANK


def test_a_shallow_fork_guided_off_the_straighter_branch_adds_no_turn_wait():
    """浅いY字で道なりでない方へ入る所は案内するが、待ちは向きの差で決めたまま（直進とみなす幅の内側は0秒）。"""
    graph = make_graph(Y_NODES, y_fork_edges(340.0, 10.0))
    lazy, _, structure = build_all(graph, spec=TURN_SPEC)
    assert transition_seconds(lazy, structure)[("SY", "YL")] == pytest.approx(0.0)


def test_a_bend_without_a_branch_adds_no_wait_even_beside_a_higher_ranked_road():
    """分かれ道の無い点（道のデータの継ぎ目）では道を選ばないので、曲がりの待ちも上位の道の待ちも足さない。
    足すと、同じカーブでも区間の継ぎ目の位置しだいで経路と所要が変わる。来た道へ戻るUターンの罰は足す。"""
    graph = make_graph(BEND_NODES, BEND_EDGES)
    lazy = lazy_of(graph)
    ranks = rank_array(lazy, {edge_id: (MAJOR if edge_id in {"BC", "CB"} else MAJOR - 1) for edge_id in BEND_EDGES})
    _, _, structure = build_all(graph, spec=TURN_SPEC, edge_rank=ranks)
    from_a = {
        target: seconds for (source, target), seconds in transition_search_seconds(lazy, structure).items()
        if source == "AB"
    }
    assert from_a == pytest.approx({"BC": 0.0, "BA": TURN_SPEC.uturn.expected_seconds})


# T字路。西から東へ来て、東の道は向こうからCへ入る一方通行なので、進めるのは北への左折だけ。
NO_ENTRY_AHEAD_EDGES = {k: PLUS_EDGES[k] for k in ("WC", "CW", "EC", "CN", "NC")}


def test_a_turn_where_the_road_ahead_is_no_entry_is_still_a_turn_at_a_branch():
    """分かれ道かは、その点に集まる道の本数で決める。進めない道（向こうから来る一方通行）も交差点の道で、
    進める道だけで数えると、交差点の左折が道のデータの継ぎ目に見え、案内も待ちも消える。"""
    graph = make_graph(ONE_WAY_NODES, NO_ENTRY_AHEAD_EDGES)
    lazy, _, structure = build_all(graph, spec=TURN_SPEC)
    index = state_index(lazy)

    turns = turn_structure.turns_along(structure, structure.entries_along([index["WC"], index["CN"]]))

    assert [(turn.index, turn.kind) for turn in turns] == [(1, turn_structure.TurnKind.LEFT)]
    assert transition_seconds(lazy, structure)[("WC", "CN")] == pytest.approx(TURN_SPEC.slow_left.expected_seconds)


def _plus_ranks(lazy, crossing_rank, entering_rank):
    return rank_array(
        lazy,
        {
            edge_id: (crossing_rank if edge_id in {"CN", "NC", "CS", "SC"} else entering_rank)
            for edge_id in PLUS_EDGES
        },
    )


def test_crossing_a_higher_ranked_road_adds_a_wait_split_by_straight_or_turning():
    """信号の無い交差点で上位の道と交わるとき、直進・左折・右折で別の升の待ちを、曲がりの減速に足す。"""
    graph = make_graph(PLUS_NODES, PLUS_EDGES)
    lazy = lazy_of(graph)
    _, _, structure = build_all(
        graph, spec=TURN_SPEC, edge_rank=_plus_ranks(lazy, MAJOR, MAJOR - 1)
    )
    seconds = transition_seconds(lazy, structure)
    assert seconds[("WC", "CE")] == pytest.approx(wait("unsignalized", "large", "yield", "straight"))
    assert seconds[("WC", "CN")] == pytest.approx(
        TURN_SPEC.slow_left.expected_seconds + wait("unsignalized", "large", "yield", "left"))
    assert seconds[("WC", "CS")] == pytest.approx(
        TURN_SPEC.slow_right.expected_seconds + wait("unsignalized", "large", "yield", "right"))
    assert transition_search_seconds(lazy, structure)[("WC", "CW")] == pytest.approx(TURN_SPEC.uturn.expected_seconds)


@pytest.mark.parametrize(
    ("crossing_rank", "entering_rank", "signal", "network_rank", "expected"),
    [
        # 上位の道が待ちの要る階級に届かなければ、小さな交差点の升を引く。
        (MAJOR - 1, MAJOR - 2, False, 0, wait("unsignalized", "small", "yield", "straight")),
        # 信号のある交差点では、信号の升を引く（基本の待ちは停止密度の材料が運ぶ）。交差点の大きさで別の升。
        (MAJOR, MAJOR - 1, True, 0, wait("signal", "large", "yield", "straight")),
        (MAJOR - 1, MAJOR - 2, True, 0, wait("signal", "small", "yield", "straight")),
        # 頂点の階級は道路網全体で数えるので、部分グラフの外へはみ出した上位の道の階級も持つ。
        (MAJOR - 1, MAJOR - 1, False, MAJOR, wait("unsignalized", "large", "yield", "straight")),
    ],
)
def test_crossing_wait_follows_the_node_rank_and_signal(crossing_rank, entering_rank, signal, network_rank, expected):
    graph = make_graph(PLUS_NODES, PLUS_EDGES)
    lazy = lazy_of(graph)
    center = lazy.node_id_to_index["C"]
    signals = np.full(lazy.node_count, -1, dtype=np.int32)
    signals[center] = 0 if signal else -1
    edge_rank = _plus_ranks(lazy, crossing_rank, entering_rank)
    node_rank = node_max_ranks(lazy.node_count, lazy.graph.edge_from, lazy.graph.edge_to, edge_rank)
    node_rank[center] = max(node_rank[center], network_rank)
    _, _, structure = build_all(
        graph,
        spec=TURN_SPEC,
        edge_rank=edge_rank,
        node_signal_place=signals,
        node_rank=node_rank,
    )
    assert transition_seconds(lazy, structure)[("WC", "CE")] == pytest.approx(expected)


@pytest.mark.parametrize(
    ("rank", "left", "right"),
    [
        # 信号のある交差点では、曲がりの減速に、交差点の大きさの升の待ちを足す（右折は二段階右折）。
        (MAJOR, TURN_SPEC.slow_left.expected_seconds + wait("signal", "large", "priority", "left"),
         TURN_SPEC.slow_right.expected_seconds + wait("signal", "large", "priority", "right")),
        (MAJOR - 1, TURN_SPEC.slow_left.expected_seconds + wait("signal", "small", "priority", "left"),
         TURN_SPEC.slow_right.expected_seconds + wait("signal", "small", "priority", "right")),
    ],
)
def test_a_turn_at_a_signal_adds_the_signal_wait_to_the_slowing(rank, left, right):
    """信号のある交差点で上位の道を渡らない通り方。直進は基本の待ち（区間が運ぶ）のほかに足さない。"""
    graph = make_graph(PLUS_NODES, PLUS_EDGES)
    lazy = lazy_of(graph)
    signals = np.full(lazy.node_count, -1, dtype=np.int32)
    signals[lazy.node_id_to_index["C"]] = 0
    _, _, structure = build_all(graph, spec=TURN_SPEC, edge_rank=_plus_ranks(lazy, rank, rank), node_signal_place=signals)
    seconds = transition_seconds(lazy, structure)
    assert (seconds[("WC", "CS")], seconds[("WC", "CN")], seconds[("WC", "CE")]) == pytest.approx((right, left, 0.0))


# 上下線の分かれた幹線を、脇道（W→A→B→E）で直進して渡る。幹線の上り線がAで、下り線がBで脇道と交わり、AとBの両方に信号がある。
DIVIDED_NODES = {"W": (35.0, 138.99), "A": (35.0, 139.0), "B": (35.0, 139.0003), "E": (35.0, 139.01),
                 "N": (35.01, 139.0), "S": (34.99, 139.0003)}


DIVIDED_EDGES = {
    "WA": ("W", "A", 900.0, 90.0), "AB": ("A", "B", 25.0, 90.0), "BE": ("B", "E", 900.0, 90.0),
    "AN": ("A", "N", 1000.0, 0.0), "NA": ("N", "A", 1000.0, 180.0),
    "BS": ("B", "S", 1000.0, 180.0), "SB": ("S", "B", 1000.0, 0.0),
}


@pytest.mark.parametrize(
    ("places", "at_b"),
    [
        # 2つの信号の頂点が同じ信号の交差点に入る: 1つの交差点として、待ちの表は1回だけ引く。
        ((0, 0), 0.0),
        # 別の交差点なら、それぞれで引く。
        ((0, 1), wait("signal", "large", "yield", "straight")),
    ],
)
def test_crossing_a_divided_road_at_a_signal_adds_the_wait_once_per_intersection(places, at_b):
    edges = DIVIDED_EDGES
    graph = make_graph(DIVIDED_NODES, edges)
    lazy = lazy_of(graph)
    signals = np.full(lazy.node_count, -1, dtype=np.int32)
    signals[[lazy.node_id_to_index["A"], lazy.node_id_to_index["B"]]] = places
    ranks = rank_array(lazy, {edge_id: (MAJOR if edge_id in {"AN", "NA", "BS", "SB"} else MAJOR - 1) for edge_id in edges})
    _, _, structure = build_all(graph, spec=TURN_SPEC, edge_rank=ranks, node_signal_place=signals)
    seconds = transition_seconds(lazy, structure)
    assert (seconds[("WA", "AB")], seconds[("AB", "BE")]) == pytest.approx(
        (wait("signal", "large", "yield", "straight"), at_b))


def test_a_signal_just_before_the_junction_on_the_same_road_does_not_hide_the_junction_wait():
    """入る区間の始点が同じ信号の交差点に入る道の継ぎ目（分かれ道でない頂点。信号の交差点は半径で点を入れる）でも、そこは
    交差点ではないので、信号の交差点では待ちの表を引く。"""
    edges = {k: v for k, v in DIVIDED_EDGES.items() if k not in {"AN", "NA"}}
    graph = make_graph(DIVIDED_NODES, edges)
    lazy = lazy_of(graph)
    signals = np.full(lazy.node_count, -1, dtype=np.int32)
    signals[[lazy.node_id_to_index["A"], lazy.node_id_to_index["B"]]] = 0
    ranks = rank_array(lazy, {edge_id: (MAJOR if edge_id in {"BS", "SB"} else MAJOR - 1) for edge_id in edges})
    _, _, structure = build_all(graph, spec=TURN_SPEC, edge_rank=ranks, node_signal_place=signals)
    assert transition_seconds(lazy, structure)[("AB", "BE")] == pytest.approx(wait("signal", "large", "yield", "straight"))


def test_a_right_turn_inside_a_signal_intersection_counts_only_the_slowing():
    """下の階級の道から、上下線の分かれた上位の道へ信号で右折する（Aで上り線を渡り、Bで下り線へ右折する）。待ちの表はAで
    1回だけ引き、Bでは曲がりの減速だけを数える。"""
    edges = DIVIDED_EDGES
    graph = make_graph(DIVIDED_NODES, edges)
    lazy = lazy_of(graph)
    signals = np.full(lazy.node_count, -1, dtype=np.int32)
    signals[[lazy.node_id_to_index["A"], lazy.node_id_to_index["B"]]] = 0
    ranks = rank_array(lazy, {edge_id: (MAJOR if edge_id in {"AN", "NA", "BS", "SB"} else MAJOR - 1) for edge_id in edges})
    _, _, structure = build_all(graph, spec=TURN_SPEC, edge_rank=ranks, node_signal_place=signals)
    seconds = transition_seconds(lazy, structure)
    assert (seconds[("WA", "AB")], seconds[("AB", "BS")]) == pytest.approx(
        (wait("signal", "large", "yield", "straight"), TURN_SPEC.slow_right.expected_seconds))


def test_node_rank_comes_from_roads_that_leave_the_node_too():
    """Nodeの階級は、そこへ入る道だけでなく出る道からも取る。

    一方通行の幹線が出ていくだけの交差点でも、渡るときの待ちが付く。
    """
    graph = make_graph(ONE_WAY_NODES, ONE_WAY_EDGES)
    lazy = lazy_of(graph)
    ranks = rank_array(
        lazy,
        {
            edge_id: (MAJOR if edge_id == "CN" else MAJOR - 1)
            for edge_id in ONE_WAY_EDGES
        },
    )
    _, _, structure = build_all(graph, spec=TURN_SPEC, edge_rank=ranks)
    assert transition_seconds(lazy, structure)[("WC", "CE")] == pytest.approx(
        wait("unsignalized", "large", "yield", "straight"))


def test_a_turn_onto_a_major_road_waits_for_both_but_kicks_off_once():
    """信号の無い交差点で上位の道へ曲がると、曲がりの減速と待ちの表の待ちを足すが、止まるのは1回なので漕ぎ出しは1回ぶん
    （重なる出来事の大きい方）だけ数える。"""
    graph = make_graph(PLUS_NODES, PLUS_EDGES)
    lazy = lazy_of(graph)
    _, _, structure = build_all(graph, spec=TURN_SPEC, edge_rank=_plus_ranks(lazy, MAJOR, MAJOR - 1))
    entries = _entries(lazy, structure)

    right, left = entries[("WC", "CS")], entries[("WC", "CN")]
    assert float(structure.turn_seconds[right]) == pytest.approx(
        TURN_SPEC.slow_right.expected_seconds + wait("unsignalized", "large", "yield", "right"))
    assert (float(structure.turn_kickoffs[right]), float(structure.turn_kickoffs[left])) == pytest.approx((1.0, 1.0))


def test_reverse_transitions_flip_direction_and_point_at_the_original_transition():
    """後ろ向きの遷移は向きだけを反転し、元の前向きの遷移の位置を持つ（遷移ごとの時間・費用はその位置で並べ替え、元の
    進行方向の値のまま運ぶ）。"""
    graph = make_graph(PLUS_NODES, PLUS_EDGES)
    lazy, _, structure = build_all(graph, spec=TURN_SPEC)
    forward = transition_seconds(lazy, structure)
    indptr, source_state, order = structure.reverse_transitions()
    backward = {}
    for target in range(structure.state_count):
        for entry in range(int(indptr[target]), int(indptr[target + 1])):
            key = (lazy.edge_ids[int(source_state[entry])], lazy.edge_ids[target])
            backward[key] = float(structure.turn_seconds[order[entry]])
    assert backward == forward


def _entries(lazy, structure):
    """`(遷移元edge_id, 遷移先edge_id) -> 遷移の位置`。"""
    return {
        (lazy.edge_ids[source], lazy.edge_ids[int(structure.target_state[entry])]): entry
        for source in range(structure.state_count)
        for entry in range(int(structure.indptr[source]), int(structure.indptr[source + 1]))
    }


def test_a_turn_takes_its_share_of_the_wait_and_of_the_kickoff():
    """曲がる所の時間は 割合 × 待ち、漕ぎ出しは割合ぶんの回数（減速だけの左折は、出来事が持つ減った回数）。直進は
    どちらも0。Uターンの秒は罰で時間に入らないが、折り返す漕ぎ出しは数える。"""
    graph = make_graph(PLUS_NODES, PLUS_EDGES)
    spec = dataclasses.replace(TURN_SPEC, slow_right=traffic.StopEvent(share=0.5, wait_seconds=3.0, kickoffs=0.5))
    lazy, _, structure = build_all(graph, spec=spec)
    entries = _entries(lazy, structure)

    def seconds_and_kickoffs(pair):
        return float(structure.turn_seconds[entries[pair]]), float(structure.turn_kickoffs[entries[pair]])

    assert seconds_and_kickoffs(("WC", "CN")) == pytest.approx((5.0, 0.75))  # 左折（減速）
    assert seconds_and_kickoffs(("WC", "CS")) == pytest.approx((1.5, 0.5))  # 右折（半分の割合で止まる）
    assert seconds_and_kickoffs(("WC", "CW")) == pytest.approx((0.0, 1.0))  # Uターン
    assert seconds_and_kickoffs(("WC", "CE")) == pytest.approx((0.0, 0.0))  # 直進


@pytest.mark.parametrize(("pair", "expected"), [
    (("SC", "CN"), (43.0, 1.0)),  # 走る道から直進で入る
    # 右折で入る: 曲がりの減速と信号の待ちに足し、漕ぎ出しは乗り直す1回
    (("EC", "CN"), (3.0 + wait("signal", "small", "priority", "right") + 43.0, 1.0)),
    # 押して歩く道どうし: 降りたままなので降り乗りを足さず、歩いて曲がるので減速も足さない。信号の待ちは歩いても要る
    (("WC", "CN"), (wait("signal", "small", "priority", "left"), 0.0)),
    # 押して歩く道から出る: 乗り直しは入る所で数え済みで、曲がる所はまだ歩いている
    (("NC", "CE"), (wait("signal", "small", "priority", "left"), 0.0)),
])
def test_a_road_ridden_on_foot_adds_one_dismount_and_no_slowing_while_walking(pair, expected):
    graph = make_graph(PLUS_NODES, PLUS_EDGES)
    lazy = lazy_of(graph)
    signals = np.full(lazy.node_count, -1, dtype=np.int32)
    signals[lazy.node_id_to_index["C"]] = 0
    _, _, structure = build_all(graph, spec=TURN_SPEC, node_signal_place=signals, on_foot={"WC", "CW", "CN", "NC"})
    entry = _entries(lazy, structure)[pair]
    assert (float(structure.turn_seconds[entry]), float(structure.turn_kickoffs[entry])) == pytest.approx(expected)
