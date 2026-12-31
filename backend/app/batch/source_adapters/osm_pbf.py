"""OSMのPBFのアダプタ（way・node・関係・敷地の面）。

**タグは絞らない**。行（どのwayを取るか）だけをプロファイルが絞る。タグは容量のごく一部
しか占めないうえ、捨てると後から解釈を変えられなくなる——分類（POIの種別・自転車が
通れるか等）は派生の側で行う。

ノードのソースは、採ったwayの頂点に加えて、道と関係なく置かれた補給・休憩の点も採る。
面（way）で描かれた補給・休憩の施設は、面の内側の1点を**wayのidの符号を反転した値**を
キーにしたノードとして採る——OSMのidは正の数で、ノードとwayはidの空間が別なので、
反転すればノードのidと重ならない。

wayの`payload`は参照ノードidをint64で並べた配列。属性として読める値ではないが、区間へ
切るときに「どのwayがどのノードを共有しているか」が要る。

関係は、どれを採るかを domain の宣言（`domain/osm_regulations.py: takes_restriction`・`domain/bicycle_routes.py: takes_relation`）
が決め、プロファイルは読むファイルだけを持つ。`payload`はメンバーの並び（種類・役割・id）で、派生がそこから関係に入った道を読む。
曲がりの禁止の関係は経由の点の位置に置き、ルートの関係はメンバーの道の点に置く。

敷地の面は、閉じた道と面の関係のどちらでも描かれるので、両方から面を組んで1つのソースにする。

pyosmiumはコールバックで動く同期の仕組みなので、別スレッドで走らせて結果を非同期側へ
渡す。1件ずつスレッドをまたぐと遅く、全件を溜めるとPBF1本ぶんがメモリに載るため、
まとまりができ次第すぐ渡す。
"""

import asyncio
import json
import logging
import queue
import struct
import threading
from collections.abc import AsyncIterator, Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any

import shapely
from shapely.geometry import LineString, Point, Polygon
from shapely.geometry.base import BaseGeometry
from shapely.ops import polygonize

from app.batch.common import fetch_file
from app.batch.ingest import AdapterInputs, Fetcher, SourceRecord, register_adapter
from app.batch.source_profile import SourceProfile, SourceSpec
from app.domain.bicycle_routes import is_route, takes_relation
from app.domain.osm_regulations import VIA_ROLE, takes_restriction
from app.domain.premises import takes_area
from app.domain.traffic import has_supply_poi_tag, is_route_network_way
from app.infrastructure import data_paths
from app.infrastructure.source_models import SourceFeatureRow

if TYPE_CHECKING:
    from app.batch.pbf_source import NodePositions, RelationAnchor

logger = logging.getLogger("ridecompass.ingest.osm_pbf")

DATA_DIR = data_paths.DATA_DIR / "pbf"

#: 配布元。`{name}`は抽出ファイルの名前（`kanto-latest.osm.pbf`等）、`{region}`はその頭の地方の名前（`kanto`）。
#: Geofabrikの日本の抽出は`asia/japan/<地方>/`の下に置かれている。`asia/japan/`の直下の古い宛先は、配布元が
#: ファイルの無い場所へ転送して404になる。
PBF_URL = "https://download.geofabrik.de/asia/japan/{region}/{name}"

_READ_TIMEOUT_SECONDS = 60.0

#: スレッド間で受け渡すまとまりの件数と、待ち行列の深さ。深さは読み手が遅れたときに
#: 読み側が先へ行きすぎないための背圧で、メモリの上限を決める。
HANDOFF_BATCH = 5_000
QUEUE_DEPTH = 4

_SENTINEL = object()


@dataclass(frozen=True)
class OsmWayRows:
    """`osm_pbf_way`の`rows`。"""

    #: 採るwayの条件。どれか1つに合えば採る。1つの条件はタグ名→許容値（`*`は値を問わない）のAND。
    #: どの条件も道の種別（`infrastructure/source_models.py: WAY_KIND_TAG`）を含める——含まない条件は種別の無い道を採りうる。
    any_of: list[dict[str, Any]] = field(default_factory=list)
    #: 読むPBF（`data/pbf/`の下）。
    file: str = "kanto-latest.osm.pbf"

    def matches(self, tags: dict[str, str]) -> bool:
        """wayを採るか。"""
        return any(_matches(tags, rule) for rule in self.any_of)


@dataclass(frozen=True)
class OsmNodeRows:
    """`osm_pbf_node`の`rows`。"""

    #: 頂点を採るwayのソース。そのソースの条件とPBFを受け継ぎ、そのうち道路網に入れる道
    #: （`domain/traffic.py: is_route_network_way`）の頂点を採る。
    referenced_by: str
    #: 道の頂点でない補給・休憩の点（点と面）も採るか。どのタグが補給・休憩かは
    #: `domain/traffic.py: SUPPLY_POI_TAGS`が決める。
    standalone_supply_poi: bool = False


@dataclass(frozen=True)
class OsmRelationRows:
    """道のソースのPBFを読むソース（関係・敷地の面）の`rows`。"""

    #: 関係を読むPBFを持つwayのソース。そのソースのPBFを読む。
    referenced_by: str


def _matches(tags: dict[str, str], rule: dict[str, Any]) -> bool:
    """1つのルール（タグ名→許容値）に対するANDマッチ。"""
    for key, allowed in rule.items():
        value = tags.get(key)
        if value is None:
            return False
        if allowed == "*":
            continue
        if isinstance(allowed, str):
            allowed = [allowed]
        if value not in allowed:
            return False
    return True


def _pbf_path(rows: OsmWayRows) -> Path:
    """PBFの場所。**pyosmiumへ渡すのは、可能なら現在位置からの相対パス**。

    非ASCIIを含む絶対パスを渡すとpyosmiumがファイルを開けない。
    """
    path = DATA_DIR / rows.file
    try:
        return path.relative_to(Path.cwd())
    except ValueError:
        return path


def way_payload(node_ids: Sequence[int]) -> bytes:
    """wayの`payload`。参照ノードidを、リトルエンディアンの符号付き64bit整数で並べる。"""
    return struct.pack(f"<{len(node_ids)}q", *node_ids)


def relation_payload(members: Sequence[tuple[str, str, int]]) -> bytes:
    """関係の`payload`。メンバーの並び（種類`n`・`w`・`r`, 役割, id）を、そのままの順でJSONの配列にしたUTF-8。"""
    return json.dumps([list(member) for member in members], separators=(",", ":")).encode()


def _area_point(node_ids: Sequence[int], coords: dict[int, tuple[float, float]]) -> Point | None:
    """面で描かれた施設を代表する点（面の内側の1点）。閉じていないwayは線の上の1点にする。"""
    points = [(coords[n][1], coords[n][0]) for n in node_ids if n in coords]
    if not points:
        return None
    if len(points) >= 4 and node_ids[0] == node_ids[-1] and len(points) == len(node_ids):
        shape = shapely.make_valid(Polygon(points))
    elif len(points) >= 2:
        shape = LineString(points)
    else:
        return Point(points[0])
    return shape.point_on_surface()


class _Handoff:
    """別スレッドが積んだまとまりを、非同期側へ流す受け渡し。"""

    def __init__(self) -> None:
        self.queue: queue.Queue = queue.Queue(maxsize=QUEUE_DEPTH)
        self._batch: list[SourceRecord] = []
        self.error: BaseException | None = None
        self._abandoned = threading.Event()

    def put(self, record: SourceRecord) -> None:
        self._batch.append(record)
        if len(self._batch) >= HANDOFF_BATCH:
            self._send()

    def flush(self) -> None:
        if self._batch:
            self._send()

    def _send(self) -> None:
        if self._abandoned.is_set():
            raise RuntimeError("読み手が途中でやめた")
        self.queue.put(self._batch)
        self._batch = []

    async def stream(self, work) -> AsyncIterator[SourceRecord]:
        """`work`を別スレッドで流し、積まれたものを順に返す。"""

        def body() -> None:
            try:
                work(self)
                self.flush()
            # スレッドの例外は何であれ本流へ運び、そこで投げ直す（握りつぶさない）。
            except BaseException as exc:  # noqa: BLE001
                self.error = exc
            finally:
                self.queue.put(_SENTINEL)

        thread = threading.Thread(target=body, daemon=True)
        thread.start()
        loop = asyncio.get_running_loop()
        try:
            while True:
                batch = await loop.run_in_executor(None, self.queue.get)
                if batch is _SENTINEL:
                    break
                for record in batch:
                    yield record
        finally:
            # 読み手が途中でやめると、積み手は満杯の待ち行列で止まったままになる。やめたことを知らせ、積み手の
            # スレッドが終わるまで待ち行列を空ける。番兵では終わりを見ない——取り消された取り出しの待ちが先に拾いうる。
            self._abandoned.set()
            while thread.is_alive():
                try:
                    self.queue.get(timeout=0.1)
                except queue.Empty:
                    pass
        if self.error is not None:
            raise self.error


def _record_replication_timestamp(path: Path, origin: dict[str, Any]) -> None:
    """PBFの素性へ`osmosis_replication_timestamp`を足す。これは**配信元がいつの断面を焼いたか**で、
    ファイルのmtime（こちらがいつ落としたか）とは別物。取れないPBFもあるので、
    取れたときだけ入れる。"""
    from app.batch.pbf_source import replication_timestamp

    stamp = replication_timestamp(path)
    if stamp:
        origin["replication_timestamp"] = stamp


def osm_way_inputs(spec: SourceSpec, profile: SourceProfile) -> AdapterInputs:
    return AdapterInputs(files=(_pbf_path(spec.rows),))


def _fetch_osm_way(spec: SourceSpec, profile: SourceProfile) -> None:
    """wayのソースが読む抽出ファイルを取る。頂点のソースは参照先のwayと同じファイルを読むので、取得を持たない。"""
    name = spec.rows.file
    fetch_file(PBF_URL.format(region=name.split("-", 1)[0], name=name), DATA_DIR / name,
               read_timeout=_READ_TIMEOUT_SECONDS, logger=logger)


@register_adapter("osm_pbf_way", rows=OsmWayRows, required=(SourceFeatureRow.payload,), inputs=osm_way_inputs,
                  fetcher=Fetcher(_fetch_osm_way, lambda: (DATA_DIR,)))
async def read_osm_ways(spec: SourceSpec, profile: SourceProfile, inputs: AdapterInputs,
                        origin: dict[str, Any]) -> AsyncIterator[SourceRecord]:
    from app.batch.pbf_source import stream_ways

    (path,) = inputs.files
    _record_replication_timestamp(path, origin)
    target = profile.target
    logger.info("OSM way: %s", path.name)

    incomplete = 0

    def work(handoff: _Handoff) -> None:
        def sink(way: dict, positions: "NodePositions") -> None:
            nonlocal incomplete
            node_ids = way["nodes"]
            coords = positions.lookup(node_ids)
            points = [coords[n] for n in node_ids if n in coords]
            # 参照ノードの座標が1つでも欠けたwayは丸ごと落とす。頂点だけ抜いて取り込むと、
            # `payload`のノード列とジオメトリの頂点が1対1で対応しなくなり、区間の位置範囲が
            # 指す頂点がずれる。参照完全な抽出（Geofabrikの地域抽出等）なら0件になる。
            if len(points) != len(node_ids):
                incomplete += 1
                return
            if len(points) < 2 or target.first_inside(points) is None:
                return
            handoff.put(SourceRecord(
                natural_key=str(way["id"]),
                geom_wkb=shapely.to_wkb(LineString([(lon, lat) for lat, lon in points])),
                attrs=way["tags"],
                payload=way_payload(node_ids),
            ))

        stream_ways(path, spec.rows.matches, sink)

    async for record in _Handoff().stream(work):
        yield record
    if incomplete:
        logger.warning("参照ノードの座標が欠けて取り込まなかったway: %d件", incomplete)


def _referenced_way_rows(spec: SourceSpec, profile: SourceProfile) -> OsmWayRows:
    """頂点を採るwayのソースの宣言。そこからは**どのwayを採るかと、どのファイルから採るか**の両方を受け継ぐ。
    片方だけ受け継ぐと、既定以外のPBFを指したプロファイルで頂点だけ別のファイルを読む。"""
    referenced_by = spec.rows.referenced_by
    way_rows = profile.source(referenced_by).rows
    if not isinstance(way_rows, OsmWayRows):
        raise ValueError(f"{spec.name} の rows.referenced_by は osm_pbf_way のソースを指してください"
                         f"（指しているもの: {referenced_by}）")
    return way_rows


def referenced_pbf_inputs(spec: SourceSpec, profile: SourceProfile) -> AdapterInputs:
    """`rows.referenced_by`が指すwayのソースのPBF。"""
    return AdapterInputs(files=(_pbf_path(_referenced_way_rows(spec, profile)),))


@register_adapter("osm_pbf_node", rows=OsmNodeRows, inputs=referenced_pbf_inputs)
async def read_osm_nodes(spec: SourceSpec, profile: SourceProfile, inputs: AdapterInputs,
                         origin: dict[str, Any]) -> AsyncIterator[SourceRecord]:
    """採ったwayが参照する頂点と、`standalone_supply_poi`なら補給・休憩の点を、タグ込みで返す。

    頂点はタグの有無で分けない——POIかどうかは派生側の判定で、生データの側では決めない。
    採るのは、`referenced_by`が指すソースの道のうち道路網に入れる道の頂点——入れない道（工事中・廃道・建物の中の通路等。
    `domain/traffic.py: is_route_network_way`）だけが参照する点は、道路網の点ではない。
    """
    from app.batch.pbf_source import stream_ways

    target = profile.target
    referenced_by = spec.rows.referenced_by
    standalone = spec.rows.standalone_supply_poi
    referenced_matches = _referenced_way_rows(spec, profile).matches

    def road_matches(tags: dict[str, str]) -> bool:
        return referenced_matches(tags) and is_route_network_way(tags)

    (path,) = inputs.files
    _record_replication_timestamp(path, origin)
    logger.info("OSM node: %s（%s の頂点%s）", path.name, referenced_by,
                "と補給・休憩の点" if standalone else "")

    def way_matches(tags: dict[str, str]) -> bool:
        return road_matches(tags) or (standalone and has_supply_poi_tag(tags))

    def work(handoff: _Handoff) -> None:
        # ノードはどのwayよりも先に流れるため、wayを処理する時点でタグは揃っている。
        tagged: dict[int, dict[str, str]] = {}

        # 同じ点を2回出さないための印は、要るノード（採るwayの頂点）の並びに付ける。道の頂点でない補給・休憩の点は、PBFに
        # 1回しか現れず、道の頂点としても出ないので、覚えなくても2回出ない。
        def node_sink(node: dict, positions: "NodePositions") -> None:
            node_id = node["id"]
            if positions.wants(node_id):
                tagged[node_id] = node["tags"]
            if standalone and has_supply_poi_tag(node["tags"]) and target.contains(node["lat"], node["lon"]):
                positions.claim([node_id])
                handoff.put(SourceRecord(
                    natural_key=str(node_id),
                    geom_wkb=shapely.to_wkb(Point(node["lon"], node["lat"])),
                    attrs=node["tags"],
                ))

        def sink(way: dict, positions: "NodePositions") -> None:
            coords = positions.lookup(way["nodes"])
            if standalone and has_supply_poi_tag(way["tags"]):
                point = _area_point(way["nodes"], coords)
                if point is not None and target.contains(point.y, point.x):
                    handoff.put(SourceRecord(
                        natural_key=str(-way["id"]),
                        geom_wkb=shapely.to_wkb(point),
                        attrs=way["tags"],
                    ))
            if not road_matches(way["tags"]):
                return
            # 位置の無い頂点と範囲の外の頂点は、どのwayから見ても出ないので、出さずに印を付けてよい。
            for node_id, fresh in zip(way["nodes"], positions.claim(way["nodes"]).tolist(), strict=True):
                location = coords.get(node_id)
                if not fresh or location is None:
                    continue
                lat, lon = location
                if not target.contains(lat, lon):
                    continue
                handoff.put(SourceRecord(
                    natural_key=str(node_id),
                    geom_wkb=shapely.to_wkb(Point(lon, lat)),
                    attrs=tagged.get(node_id, {}),
                ))

        stream_ways(path, way_matches, sink, node_sink=node_sink)

    async for record in _Handoff().stream(work):
        yield record


async def _read_relations(
    profile: SourceProfile, inputs: AdapterInputs, origin: dict[str, Any], what: str,
    takes: Callable[[dict[str, str], list[tuple[str, str, int]]], bool],
    anchors: Callable[[list[tuple[str, str, int]]], list["RelationAnchor"]],
    counted: Callable[[dict[str, str]], bool] = lambda _tags: True,
) -> AsyncIterator[SourceRecord]:
    """`takes`（タグとメンバーの並びから採るかを決める domain の宣言）が採る関係を、タグとメンバーの並び込みで、位置の候補
    （`anchors`がメンバーの並びから選ぶ。道の候補はその道の点の並び）のうち範囲に入る最初の点に置いて返す。範囲もこの点で絞り、
    どの候補の位置もPBFに無い関係は落とし、そのうち`counted`に当たるものを数えて知らせる。"""
    from app.batch.pbf_source import stream_relations

    (path,) = inputs.files
    _record_replication_timestamp(path, origin)
    target = profile.target
    logger.info("OSM の%s: %s", what, path.name)

    unplaced = 0

    def chosen(tags: dict[str, str], members: list[tuple[str, str, int]]) -> list["RelationAnchor"]:
        return anchors(members) if takes(tags, members) else []

    def work(handoff: _Handoff) -> None:
        def sink(relation: dict, locations: list[tuple[float, float]]) -> None:
            nonlocal unplaced
            if not locations:
                if counted(relation["tags"]):
                    unplaced += 1
                return
            inside = target.first_inside(locations)
            if inside is None:
                return
            lat, lon = inside
            handoff.put(SourceRecord(
                natural_key=str(relation["id"]),
                geom_wkb=shapely.to_wkb(Point(lon, lat)),
                attrs=relation["tags"],
                payload=relation_payload(relation["members"]),
            ))

        stream_relations(path, chosen, sink)

    async for record in _Handoff().stream(work):
        yield record
    if unplaced:
        logger.warning("位置が PBF に無くて取り込まなかった%s: %d件", what, unplaced)


def _via(members: list[tuple[str, str, int]]) -> list["RelationAnchor"]:
    """経由のメンバー。"""
    return [(kind, ref) for kind, role, ref in members if role == VIA_ROLE]


def _route_parts(members: list[tuple[str, str, int]]) -> list["RelationAnchor"]:
    """ルートを成すメンバー（道と、入れ子の関係。並びの順）。役割は問わない。"""
    return [(kind, ref) for kind, _, ref in members if kind in ("w", "r")]


@register_adapter("osm_pbf_restriction", rows=OsmRelationRows, required=(SourceFeatureRow.payload,),
                  inputs=referenced_pbf_inputs)
async def read_osm_restrictions(spec: SourceSpec, profile: SourceProfile, inputs: AdapterInputs,
                                origin: dict[str, Any]) -> AsyncIterator[SourceRecord]:
    """曲がりの禁止の関係を、経由の点の位置に置いて返す。"""
    async for record in _read_relations(profile, inputs, origin, "曲がりの禁止の関係", takes_restriction, _via):
        yield record


@register_adapter("osm_pbf_route", rows=OsmRelationRows, required=(SourceFeatureRow.payload,),
                  inputs=referenced_pbf_inputs)
async def read_osm_routes(spec: SourceSpec, profile: SourceProfile, inputs: AdapterInputs,
                          origin: dict[str, Any]) -> AsyncIterator[SourceRecord]:
    """自転車ルートの関係とルートの一部になりうる関係を、メンバーの道の点を並びの順に見て範囲に入る最初の点に置いて返す。採った
    メンバーの関係（入れ子）の道の点も親の位置の候補にする——superroute のように、親は道を持たず子だけを持つことがある。位置が
    無くて落とした数は、ルートだけを数える（ルートの一部は、どのルートの子でもないものも採る）。

    道の行をたどる読み手（派生の段）は位置を読まない。位置は範囲で絞るためと、生データの表が位置を必ず持つためにある。範囲の判定を
    道のソース（点が1つでも範囲に入る道を採る）とそろえ、道路網に入る道を持つルートを落とさない——範囲の外から描き始めた道だけが
    メンバーのルートも採る。そのためメンバーの道の全部の点の位置を持つが、採る関係が少なく、持つ点は道路網の点のごく一部に収まる
    （実測は docs/modules/backend/static-road-attributes.md「取込の持つ量」）。
    """
    async for record in _read_relations(profile, inputs, origin, "ルートの関係", lambda tags, _members: takes_relation(tags),
                                        _route_parts, is_route):
        yield record


#: 関係の面の、穴を描くメンバーの役割。ほかの役割（役割の無いものも）は外周に数える（OSMの面の関係の決まり）。
_INNER_ROLE = "inner"


def _premises_area(lines: list[tuple[str, list[tuple[float, float]]]]) -> shapely.MultiPolygon | None:
    """面を描く線（役割, 点の位置（緯度, 経度）の並び）から組んだ面。外周の線を輪につないで面にし、内周の線の面を引く。面が
    組めなければNone。線のつなぎ方は描かれた順に頼らず、端の点が重なるものをつなぐ（関係のメンバーの順は決まっていない）。"""
    def polygons(inner: bool) -> BaseGeometry:
        parts = [LineString([(lon, lat) for lat, lon in points]) for role, points in lines
                 if (role == _INNER_ROLE) == inner and len(points) >= 2]
        return shapely.union_all(list(polygonize(shapely.get_parts(shapely.union_all(parts)))))

    area = shapely.difference(polygons(False), polygons(True))
    pieces = [part for part in shapely.get_parts(area) if isinstance(part, Polygon) and not part.is_empty]
    return shapely.MultiPolygon(pieces) if pieces else None


@register_adapter("osm_pbf_premises", rows=OsmRelationRows, inputs=referenced_pbf_inputs)
async def read_osm_premises(spec: SourceSpec, profile: SourceProfile, inputs: AdapterInputs,
                            origin: dict[str, Any]) -> AsyncIterator[SourceRecord]:
    """入場料の要る園の敷地（どれを採るかは`domain/premises.py: takes_area`）を、閉じた道と面の関係から面に組んで返す。キーは
    `way/<id>`・`relation/<id>`（道と関係はidの空間が別）。面の点が1つでも範囲に入れば採り、面が組めないものは数えて知らせる。"""
    from app.batch.pbf_source import stream_areas

    (path,) = inputs.files
    _record_replication_timestamp(path, origin)
    target = profile.target
    logger.info("OSM の敷地: %s", path.name)

    broken = 0

    def work(handoff: _Handoff) -> None:
        def sink(raw: dict, lines: list[tuple[str, list[tuple[float, float]]]]) -> None:
            nonlocal broken
            if target.first_inside(point for _, points in lines for point in points) is None:
                return
            area = _premises_area(lines)
            if area is None:
                broken += 1
                return
            handoff.put(SourceRecord(
                natural_key=f"{'way' if raw['kind'] == 'w' else 'relation'}/{raw['id']}",
                geom_wkb=shapely.to_wkb(area),
                attrs=raw["tags"],
            ))

        stream_areas(path, takes_area, sink)

    async for record in _Handoff().stream(work):
        yield record
    if broken:
        logger.warning("面が組めなくて取り込まなかった敷地: %d件", broken)
