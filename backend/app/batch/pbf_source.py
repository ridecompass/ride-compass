"""PBFファイルの読み取り（pyosmium）。osmiumへの依存をこのモジュールに閉じ込める。

pyosmium（requirements-batch.txt、web運用では未インストール）はこのモジュール以外から
importしない。呼び出し側はこのモジュールを実行時にのみ読み込む。

ノードの位置は、pyosmiumの位置の索引（PBFの全ノードの位置を持つ）を使わずに、採るwayが参照するノードの分だけ持つ。
そのためPBFを2回読む——1回目で採るwayの参照のidを集め、2回目でそのidのノードの位置を持ってからwayを流す。
"""

from array import array
from collections.abc import Callable, Iterable
from pathlib import Path

import numpy as np
import osmium
from numpy.typing import NDArray

from app.domain.geo import to_degrees

#: way1件ぶんの生データ（id・タグ・参照ノードid列）と、要るノードの位置（参照ノードの座標は`NodePositions.lookup`で引く）。
_WaySink = Callable[[dict, "NodePositions"], None]

#: 関係の位置の候補にするメンバー（種類`n`の点か`w`の道か`r`の関係, id）。
RelationAnchor = tuple[str, int]

#: 関係1件ぶんの生データ（id・タグ・メンバーの並び（種類`n`・`w`・`r`, 役割, id））と、位置の候補の点の位置（緯度, 経度。
#: 候補の並びのまま、道の候補はその道の点の並びに開く。PBFに位置の無い点は入らない）。
_RelationSink = Callable[[dict, list[tuple[float, float]]], None]

#: node1件ぶんの生データ（id・タグ・座標）と、要るノードの位置（tag_filterを通ったwayが参照するかは`NodePositions.wants`）。
_NodeSink = Callable[[dict, "NodePositions"], None]

#: 2回目に読んだノードを、要るかを照らす前に溜める件数。溜める配列のメモリの上限を決める。
NODE_CHUNK = 1_000_000

#: 位置がまだ無い印。libosmiumの`Location`の未定義の座標と同じ値で、有効な座標（±1,800,000,000）とは重ならない。
_UNDEFINED = np.iinfo(np.int32).max

def replication_timestamp(path: Path) -> str | None:
    """配信元がPBFを焼いた断面の時刻（ヘッダの`osmosis_replication_timestamp`）。無ければNone。"""
    return osmium.io.Reader(str(path)).header().get("osmosis_replication_timestamp") or None


class NodePositions:
    """要るノード（`wanted`。昇順・一意のid）の位置と、読み手が付ける印（`claim`）だけを持つ。持つのは1ノードにつきidと
    座標と印の17B。

    pyosmiumのidの集合（`IdTracker`）は件数ではなくidの幅で大きくなるので使わず、昇順の配列を二分探索で引く。
    """

    def __init__(self, wanted: NDArray[np.int64]):
        self._ids = wanted
        self._x = np.full(len(wanted), _UNDEFINED, dtype=np.int32)
        self._y = np.full(len(wanted), _UNDEFINED, dtype=np.int32)
        self._claimed = np.zeros(len(wanted), dtype=np.bool_)

    def _positions(self, ids: NDArray[np.int64]) -> tuple[NDArray[np.intp], NDArray[np.bool_]]:
        """`ids`の各々が`wanted`のどこにあるかと、あるか。"""
        pos = np.searchsorted(self._ids, ids)
        hit = pos < len(self._ids)
        hit[hit] = self._ids[pos[hit]] == ids[hit]
        return pos, hit

    def wants(self, node_id: int) -> bool:
        return bool(self._positions(np.array([node_id], dtype=np.int64))[1][0])

    def keep(self, ids: NDArray[np.int64], x: NDArray[np.int32], y: NDArray[np.int32]) -> None:
        """読んだノード（id・1e-7度の経度と緯度）のうち、要るものの位置を持つ。"""
        pos, hit = self._positions(ids)
        self._x[pos[hit]] = x[hit]
        self._y[pos[hit]] = y[hit]

    def lookup(self, refs: list[int]) -> dict[int, tuple[float, float]]:
        """参照のうち位置を持つものの座標（node_id -> (lat, lon)）。"""
        ids = np.array(refs, dtype=np.int64)
        pos, hit = self._positions(ids)
        pos = pos[hit]
        found = self._x[pos] != _UNDEFINED
        pos = pos[found]
        # libosmiumの`Location.lat`も、座標の単位の整数の倍精度の割り算なので、同じ値になる。
        lats = to_degrees(self._y[pos]).tolist()
        lons = to_degrees(self._x[pos]).tolist()
        return dict(zip(ids[hit][found].tolist(), zip(lats, lons, strict=True), strict=True))

    def claim(self, ids: list[int]) -> NDArray[np.bool_]:
        """`ids`の各々が、要るノードで、まだ印が無く、`ids`の中で最初に現れたものかを返し、そのノードに印を付ける。

        要るノードでないidには印を付けられず、いつもFalseになる。
        """
        ids_array = np.array(ids, dtype=np.int64)
        pos, hit = self._positions(ids_array)
        candidates = np.flatnonzero(hit)
        candidates = candidates[np.unique(pos[candidates], return_index=True)[1]]
        candidates = candidates[~self._claimed[pos[candidates]]]
        self._claimed[pos[candidates]] = True
        fresh = np.zeros(len(ids_array), dtype=np.bool_)
        fresh[candidates] = True
        return fresh


class _PositionBatch:
    """読んだノードの位置を`NODE_CHUNK`件まで溜め、溜まるたびに`NodePositions.keep`へ渡す（溜める配列のメモリを抑える）。"""

    def __init__(self, positions: NodePositions):
        self._positions = positions
        self._ids, self._xs, self._ys = array("q"), array("i"), array("i")

    def add(self, node_id: int, location) -> None:
        self._ids.append(node_id)
        self._xs.append(location.x)
        self._ys.append(location.y)
        if len(self._ids) >= NODE_CHUNK:
            self.flush()

    def flush(self) -> None:
        self._positions.keep(np.frombuffer(self._ids, dtype=np.int64), np.frombuffer(self._xs, dtype=np.int32),
                             np.frombuffer(self._ys, dtype=np.int32))
        del self._ids[:], self._xs[:], self._ys[:]


def _tags(entity) -> dict[str, str]:
    return {t.k: t.v for t in entity.tags}


def _referenced_node_ids(path: str, tag_filter: Callable[[dict[str, str]], bool]) -> NDArray[np.int64]:
    """1回目: tag_filterを通ったwayが参照するノードのid（昇順・一意）。"""
    refs = array("q")
    for w in osmium.FileProcessor(path, osmium.osm.WAY):
        if isinstance(w, osmium.osm.Way) and tag_filter(_tags(w)):
            refs.extend(n.ref for n in w.nodes)
    return np.unique(np.frombuffer(refs, dtype=np.int64))


def stream_ways(
    pbf_path: str | Path,
    tag_filter: Callable[[dict[str, str]], bool],
    sink: _WaySink,
    node_sink: _NodeSink | None = None,
) -> None:
    """PBF内の全way（・node_sink指定時はタグを持つnodeも）を読み、tag_filterを通ったwayとタグを持つnodeを
    それぞれのsinkへ流す（ブロッキング）。nodeはどのwayよりも先に流す。

    抽出ファイルの境界付近では、wayが参照するノードがファイルに含まれず、そのノードの座標は渡らない。
    """
    path = str(pbf_path)
    positions = NodePositions(_referenced_node_ids(path, tag_filter))
    batch = _PositionBatch(positions)
    nodes_done = False
    for entity in osmium.FileProcessor(path, osmium.osm.NODE | osmium.osm.WAY):
        if isinstance(entity, osmium.osm.Node):
            if nodes_done:
                raise ValueError(f"{path}: wayの後にnodeがある（nodeが先に並んだPBFだけを読める）")
            location = entity.location
            if not location.valid():
                continue
            batch.add(entity.id, location)
            # タグ無しnode（大多数の形状点）はタグ辞書の構築自体を省略する。
            if node_sink is not None and entity.tags:
                node_sink({"id": entity.id, "tags": _tags(entity), "lat": location.lat, "lon": location.lon},
                          positions)
            continue
        if not isinstance(entity, osmium.osm.Way):
            continue
        if not nodes_done:
            batch.flush()
            nodes_done = True
        tags = _tags(entity)
        if not tag_filter(tags):
            continue
        sink({"id": entity.id, "tags": tags, "nodes": [n.ref for n in entity.nodes]}, positions)
    if not nodes_done:
        batch.flush()


def stream_relations(
    pbf_path: str | Path,
    anchors: Callable[[dict[str, str], list[tuple[str, str, int]]], list[RelationAnchor]],
    sink: _RelationSink,
    nested: Callable[[dict[str, str], list[tuple[str, str, int]]], list[RelationAnchor]] | None = None,
) -> None:
    """PBF内の関係のうち、`anchors`（タグとメンバーの並びから、位置の候補にするメンバーの並びを返す。採らない関係は空）が候補を
    選んだものを、候補の点の位置と一緒にsinkへ流す（ブロッキング）。道の候補は、その道の全部の点を並びの順に候補にする。関係の候補
    （入れ子の関係）は、`anchors`がまだ採っていなければ`nested`（`anchors`と同じ形。採らない子は空）で選び直し、採った子もsinkへ
    流して、たどった先の点も親の候補にする。同じ関係を2回たどらないので、関係が輪になっていても止まる。`nested`が無ければ入れ子は
    たどらない。

    pyosmium の`FileProcessor.with_locations`は読んだノードの位置を全部メモリに持つので使わず、要る点の位置だけを持つ。そのため
    PBFを候補の種類の分だけ読む: 関係だけを読んで候補を集め（入れ子の子を採るなら、その深さの分だけ関係を読み直す）、道の候補が
    あれば道だけを読んでその点の並びを持ち、nodeだけを読んで点の位置を持つ。持つのは採った関係と、入れ子の子として採れる関係のid と、
    候補の道の点の並びと、それらの点の位置だけ（入れ子をたどるために全部の関係のメンバーを持たない）。pyosmiumのidの絞り（`osmium.filter.IdFilter`）は件数でなく
    idの幅で大きくなるので使わず、点は`NodePositions`の二分探索で、道と関係はidの集合で絞る。
    """
    path = str(pbf_path)
    taken: dict[int, tuple[dict, list[RelationAnchor]]] = {}

    nestable: set[int] = set()

    def read_relations(choose: Callable[[dict[str, str], list[tuple[str, str, int]]], list[RelationAnchor]],
                       wanted: set[int] | None = None) -> None:
        for relation in osmium.FileProcessor(path, osmium.osm.RELATION):
            if not isinstance(relation, osmium.osm.Relation) or (wanted is not None and relation.id not in wanted):
                continue
            tags = _tags(relation)
            members = [(member.type, member.role, member.ref) for member in relation.members]
            candidates = choose(tags, members)
            if candidates:
                taken[relation.id] = ({"id": relation.id, "tags": tags, "members": members}, candidates)
            elif nested is not None and wanted is None and nested(tags, members):
                nestable.add(relation.id)

    def nested_children(parents: Iterable[int]) -> set[int]:
        """`parents`の候補の関係のうち、入れ子の子として採るとPBFを一度読んで分かっているもの（抽出に無い子・採らない子のために
        関係を読み直さない）。"""
        return {ref for relation_id in parents if relation_id in taken
                for kind, ref in taken[relation_id][1] if kind == "r"} & nestable

    read_relations(anchors)
    pending = nested_children(taken)
    while pending and nested is not None:
        read_relations(nested, pending)
        pending = nested_children(pending) - taken.keys()
    wanted_ways = {ref for _, candidates in taken.values() for kind, ref in candidates if kind == "w"}
    way_nodes: dict[int, array] = {}
    if wanted_ways:
        for way in osmium.FileProcessor(path, osmium.osm.WAY):
            if isinstance(way, osmium.osm.Way) and way.id in wanted_ways:
                way_nodes[way.id] = array("q", (node.ref for node in way.nodes))

    def anchor_nodes(candidates: list[RelationAnchor], visited: set[int]) -> list[int]:
        nodes: list[int] = []
        for kind, ref in candidates:
            if kind == "n":
                nodes.append(ref)
            elif kind == "w":
                nodes.extend(way_nodes.get(ref, ()))
            elif ref in taken and ref not in visited:
                visited.add(ref)
                nodes.extend(anchor_nodes(taken[ref][1], visited))
        return nodes

    relation_nodes = [(raw, anchor_nodes(candidates, {raw["id"]})) for raw, candidates in taken.values()]
    positions = NodePositions(np.unique(np.array(
        [node_id for _, nodes in relation_nodes for node_id in nodes], dtype=np.int64)))
    batch = _PositionBatch(positions)
    for node in osmium.FileProcessor(path, osmium.osm.NODE):
        if isinstance(node, osmium.osm.Node) and node.location.valid():
            batch.add(node.id, node.location)
    batch.flush()
    for raw, nodes in relation_nodes:
        located = positions.lookup(nodes)
        sink(raw, [located[node_id] for node_id in nodes if node_id in located])
