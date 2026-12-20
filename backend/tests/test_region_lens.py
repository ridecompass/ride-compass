"""地図のレンズ——`GET /api/region/lens-tiles/{lens_id}/{z}/{x}/{y}.pbf`（道ごとの1kmあたりの代償の秒を載せたタイル）と、`GET /api/cost-axes`の
色の物差しから刻んだ段。

道路網は本番と同じ置き場から読ませ（`tests/route_world.py`）、差し替えるのは天気（無風の予報）だけ。

ここで見ないもの:
- 走行の模型の体力の内訳そのもの → `test_cycling_speed.py`
- 代償の秒の式（つまみ・倍率・α・β） → `test_ledger_costs.py`
- 地図の向きでどちらの値を塗るか（式の木） → `test_way_value_formula.py`
- タイルの道の形と焼き方（路面タイルと同じSQL） → `test_road_tile_sql.py`。ここではタイルを組む部品を、道の形を焼かない代役にする
- 持ちの鍵の組み立て（`infrastructure/cache_identity.py: dynamic_tile_key`）は、ここで入口から当たり外れを見る
"""

import bisect

import httpx
import mapbox_vector_tile
import numpy as np
import pytest

from app.api import dependencies
from app.domain.cost_preference import CostPreference
from app.domain.model_settings import current_model_settings
from app.domain.cost_axes import EFFORT_AXES, LensScale, replace_cost_axes
from app.domain.region import tile_position
from app.domain.route_request import ASSUMED_SPEED_KMH
from app.domain.traffic import POI_COUNT_KINDS, stop_event
from app.domain.gradient import ROAD_BEARING_LEAF
from app.domain.lens_total import LENS_VALUE_DECIMALS
from app.domain.lens_values import LENS_AGAINST_LEAF, LENS_ALONG_LEAF
from app.domain.road_features import feature_key_of
from app.domain.traffic import stop_count_material_ids
from app.main import app
from app.services import lens_service
from app.infrastructure.vector_tile import LENS_LAYER_NAME
from app.services.lens_service import LensService, new_response_cache
from app.services.time_frame_service import TimeFrameService, new_frame_cache
from dataclasses import replace
from datetime import datetime, timedelta

from app.domain.time_zone import JST
from app.domain.road_network_build import NetworkRegulations
from app.domain.traffic_regulation import REGULATION_KINDS, RegulationKind, RegulationSlot
from app.infrastructure.msm_client import MsmUnavailableError
from tests.cost_axes_fixture import ROLLING_AXIS, cost_axes, cost_axes_declared, linear_burden, rolling_road_classes, rolling_scale
from tests.road_class_fixture import classification, replaced_road_classes, road_classes
from tests.fake_external_log import record_external_calls
from tests.road_network_fixture import road_network as build_road_network
from tests.tuning_fixture import TUNED, TUNING
from tests.route_world import (
    covered_by,
    BAD_MATERIAL, CALM, COORDINATES, CENTER, NODE_OF, NORTH_EAST, SOUTH_WEST, WAYS, Weather, at, edges_of, generator_for, road_network,
    serve_road_network,
)

#: 避けたい材料（1の道）が1kmあたり2の重さになる道のストレスの軸。
ROUGH_WEIGHT = 2.0
AXES = cost_axes(burden={"rough": linear_burden(BAD_MATERIAL, ROUGH_WEIGHT)})
#: 無風で、標準より暑い日の予報（空気が薄い）。
HOT = replace(CALM, temperature_c=np.full_like(CALM.temperature_c, 35.0))
#: 北から6m/sで吹く予報。
NORTH_WIND = replace(CALM, speed_ms=np.full_like(CALM.speed_ms, 6.0))
#: 引いたズームの、格子の真ん中を含むタイル。
Z = 12
X, Y = (int(v) for v in tile_position(COORDINATES[CENTER][1], COORDINATES[CENTER][0], Z))
#: タイルへ焼く材料の丸めの幅。丸めた値どうしの和は、足した数だけこの幅の半分ずつずれうる。
STEP = 10.0 ** -LENS_VALUE_DECIMALS
#: どれも格子の真ん中のノードに接する道（タイルの端で切れない）。201は南から北へ、103は西から東へ向く。
FLAT_ROUGH_WAY, CLIMBING_WAY, STOPPING_WAY = 103, 201, 104
#: 格子の真ん中から東へ4区間（どれも約90m）の道。区間2だけが避けたい材料1で、路面（とその区分`SURFACE_CLASS`）が砂利。
PARTLY_ROUGH_WAY = 50
#: 路面の区分の材料（分け方「surface」。区分の鍵は路面の値のまま）。
SURFACE_CLASS = "class:surface"
_PART_NODES = {500 + i: (COORDINATES[CENTER][0], round(COORDINATES[CENTER][1] + i * 0.001, 7)) for i in range(5)}
_PART_SEGMENTS = {(PARTLY_ROUGH_WAY, i): (500 + i, 501 + i) for i in range(4)}


def _key(way: int) -> str:
    """1区間の道`way`のフィーチャーの鍵（格子の道はどれも1区間で、ほかの道とはつながらない）。"""
    return feature_key_of(way, 0, 0)


def _partly_rough_network():
    def surface(rows):
        return ["gravel" if segment == 2 else "asphalt" for segment in rows.segment.tolist()]

    return build_road_network(
        _PART_NODES, _PART_SEGMENTS, elevation_of={edge: (0.0, 0.0) for edge in _PART_SEGMENTS},
        numeric={BAD_MATERIAL: lambda rows: (rows.segment == 2).astype(float),
                 **{material: lambda rows: np.zeros(len(rows.way)) for material in stop_count_material_ids()}},
        categorical={"highway": lambda rows: ["residential"] * len(rows.way), "surface": surface, SURFACE_CLASS: surface})


def _middle_of_rough_segment() -> tuple[float, float]:
    """道50の区間2の真ん中（経度, 緯度）。"""
    (lat, west), (_, east) = _PART_NODES[502], _PART_NODES[503]
    return (west + east) / 2, lat


@pytest.fixture
def rough_axis_declared():
    replace_cost_axes(AXES)
    yield


async def _encode(z, x, y, keys, shapes, materials) -> bytes:
    """タイルを組む部品の代役。道の形は焼かず、どの道も、材料をプロパティに持つ点にする。"""
    assert len(keys) == len(shapes)
    return mapbox_vector_tile.encode([{"name": LENS_LAYER_NAME, "features": [
        {"geometry": "POINT(0 0)", "properties": {"feature_key": key, **materials.get(key, {})}} for key in keys]}])


class _Encoder:
    encode_lens_tile = staticmethod(_encode)


def _decoded(tile: bytes) -> dict[str, dict[str, float]]:
    """タイルの道の鍵→材料（材料の無い道は空）。"""
    layer = mapbox_vector_tile.decode(tile).get(LENS_LAYER_NAME, {"features": []})
    return {(properties := dict(feature["properties"])).pop("feature_key"): properties for feature in layer["features"]}


@pytest.fixture
async def client(override_dependency, road_network_root):
    override_dependency(dependencies.get_lens_service, lambda: _lens_service(Weather()))
    override_dependency(dependencies.get_region_service, lambda: _Encoder())
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        yield client


async def _lens(client, lens_id: str, **preference: float | str) -> dict[str, dict[str, float]]:
    response = await client.get(f"/api/region/lens-tiles/{lens_id}/{Z}/{X}/{Y}.pbf",
                                params={"speed_kmh": ASSUMED_SPEED_KMH, **preference})
    assert response.status_code == 200, response.text
    return _decoded(response.content)


def _lens_service(weather: Weather, responses=None) -> LensService:
    """天気の代役`weather`を読む地図のレンズ（コマの一覧も同じ代役から作る）。"""
    return LensService(weather, responses if responses is not None else new_response_cache(),
                       TimeFrameService(weather, new_frame_cache()))


def _serve_weather(override_dependency, weather: Weather) -> LensService:
    """地図のレンズと、そのコマの一覧に、同じ天気の代役を読ませる（持ちは本番と同じく、要求をまたいで1つ）。その地図のレンズを返す。"""
    time_frames = TimeFrameService(weather, new_frame_cache())
    lens = LensService(weather, new_response_cache(), time_frames)
    override_dependency(dependencies.get_lens_service, lambda: lens)
    override_dependency(dependencies.get_time_frame_service, lambda: time_frames)
    return lens


async def _lens_frame(client, hours_ahead: int) -> str:
    """今の正時から`hours_ahead`時間先の正時の風を引く、レンズのコマの印。"""
    response = await client.get("/api/region/time-frames")
    assert response.status_code == 200, response.text
    frames = response.json()["lens"]
    hour = datetime.fromisoformat(frames[0]["start"]) + timedelta(hours=hours_ahead)
    [key] = [frame["key"] for frame in frames if datetime.fromisoformat(frame["start"]) <= hour < datetime.fromisoformat(frame["end"])]
    return key


async def _lens_frame_at(service: TimeFrameService, moment: datetime) -> str:
    """時刻`moment`の風を引くレンズのコマの印。"""
    [key] = [frame.key for frame in (await service.frames()).lens if frame.start <= moment < frame.end]
    return key


async def _materials(service: LensService, lens_id: str, frame: str | None) -> dict[str, dict[str, float]] | None:
    body = await service.lens_tile(lens_id, Z, X, Y, frame, None, ASSUMED_SPEED_KMH, CostPreference(), current_model_settings(),
                                   _encode)
    return None if body is None else _decoded(body)


async def test_each_axis_lens_paints_its_own_penalty_seconds_per_km_and_the_total_paints_their_sum(
        client, rough_axis_declared, road_network_root):
    """軸ごとのレンズはその軸の分だけの1kmあたりの代償の秒、総合はその和。平らな道は体力の代償が0なので、道のストレスの秒だけ。
    登りは辿る向きでだけ登坂の秒がかかる。"""
    await serve_road_network(road_network_root, road_network(
        WAYS, COORDINATES, bad_ways=(FLAT_ROUGH_WAY,), gradient_of={CLIMBING_WAY: 6.0}))

    total = await _lens(client, "total")
    by_axis = {axis_id: await _lens(client, axis_id) for axis_id in (*EFFORT_AXES, "rough")}

    burden_seconds = TUNING["cost.burden_seconds_per_km"] * ROUGH_WEIGHT
    flat = total[_key(FLAT_ROUGH_WAY)]
    assert (flat[LENS_ALONG_LEAF], flat[LENS_AGAINST_LEAF]) == pytest.approx((burden_seconds, burden_seconds), abs=STEP)
    assert by_axis["rough"][_key(FLAT_ROUGH_WAY)][LENS_ALONG_LEAF] == pytest.approx(burden_seconds, abs=STEP)
    climb = by_axis["ascent"][_key(CLIMBING_WAY)]
    assert climb[LENS_ALONG_LEAF] > 0.0 == climb[LENS_AGAINST_LEAF]
    for leaf in (LENS_ALONG_LEAF, LENS_AGAINST_LEAF):
        assert total[_key(CLIMBING_WAY)][leaf] == pytest.approx(
            sum(values[_key(CLIMBING_WAY)][leaf] for values in by_axis.values()), abs=STEP * len(by_axis))


async def test_the_route_and_the_map_lens_count_the_same_seconds_on_the_same_roads(client, rough_axis_declared, road_network_root):
    """ルートの線（区間）の軸ごとの代償の秒を足すと、通った道ごとの地図のレンズの値（1kmあたりの秒、通った向き）に道の長さを
    掛けて足したものと同じになる。合わないと、ルートの線と周りの道が同じ道で違う色になる。候補の内訳はルート全体の損なので、
    来た道と曲がる向きで決まる曲がる所の漕ぎ出しを停止の軸の秒に含め、ほかの軸は区間の和のまま、和は費用に合う。"""
    network = road_network(WAYS, COORDINATES, bad_ways=(FLAT_ROUGH_WAY,), gradient_of={CLIMBING_WAY: 6.0},
                           stop_density_of={STOPPING_WAY: 3.0})
    candidates = (await (await generator_for(road_network_root, network)).generate_via_waypoints(
        at(SOUTH_WEST), [], destination=at(NORTH_EAST), max_routes=3, start_time=datetime(2026, 5, 1, 9, tzinfo=JST))).candidates
    # 格子はタイルの端をまたぐので、格子のノードを含むタイルを全部取って重ねる（またぐ道は両方のタイルに同じ値で載る）。
    tiles = {tuple(int(v) for v in tile_position(lon, lat, Z)) for lat, lon in COORDINATES.values()}
    lenses: dict[str, dict[str, dict[str, float]]] = {}
    for axis_id in (*EFFORT_AXES, "rough"):
        lenses[axis_id] = {}
        for x, y in tiles:
            response = await client.get(f"/api/region/lens-tiles/{axis_id}/{Z}/{x}/{y}.pbf", params={"speed_kmh": ASSUMED_SPEED_KMH})
            assert response.status_code == 200, response.text
            lenses[axis_id].update(_decoded(response.content))

    assert candidates
    for candidate in candidates:
        expected = dict.fromkeys(lenses, 0.0)
        for way, segment, forward in edges_of(candidate):
            (row,) = np.flatnonzero((network.edge_way_id == way) & (network.edge_segment == segment)
                                    & (network.edge_forward == forward))
            km = float(network.distance_m[row]) / 1000.0
            for axis_id, values in lenses.items():
                expected[axis_id] += values[_key(way)][LENS_ALONG_LEAF if forward else LENS_AGAINST_LEAF] * km
        line = {axis_id: sum(segment.penalty.axis_seconds[axis_id] for segment in candidate.segments) for axis_id in lenses}
        assert line == pytest.approx(expected, abs=0.5)
        penalty = candidate.penalty
        others = [axis_id for axis_id in lenses if axis_id != "stopping"]
        assert {axis_id: penalty.axis_seconds[axis_id] for axis_id in others} \
            == pytest.approx({axis_id: line[axis_id] for axis_id in others}, abs=0.5)
        assert candidate.estimated_duration_seconds + penalty.total_seconds == pytest.approx(candidate.cost_seconds, abs=0.5)


async def test_the_map_paints_a_climb_alike_at_any_hour_and_the_total_in_the_air_of_the_route(
        client, rough_axis_declared, road_network_root, override_dependency):
    """地図の登坂は、同じ坂なら予報の空気（暑い日の気温）に依らず同じ値で塗る（時刻で坂の色が変わらない）。総合はルートと同じ区間・
    同じ時刻の予報の空気で解き、暑い日のルートが坂の道を登る区間の秒の和は、暑い日の総合のレンズの値に道の長さを掛けたものと同じ
    （違えば、ルートの線と周りの道が総合で違う色になる）。"""
    network = road_network(WAYS, COORDINATES, gradient_of={CLIMBING_WAY: 6.0})
    candidates = (await (await generator_for(road_network_root, network, HOT)).generate_via_waypoints(
        at(NODE_OF[0, 1]), [], destination=at(CENTER), max_routes=3, start_time=datetime(2026, 5, 1, 9, tzinfo=JST))).candidates
    standard = {lens_id: (await _lens(client, lens_id))[_key(CLIMBING_WAY)][LENS_ALONG_LEAF] for lens_id in ("ascent", "total")}
    override_dependency(dependencies.get_lens_service, lambda: _lens_service(Weather(HOT)))
    hot = {lens_id: (await _lens(client, lens_id))[_key(CLIMBING_WAY)][LENS_ALONG_LEAF] for lens_id in ("ascent", "total")}
    (row,) = np.flatnonzero((network.edge_way_id == CLIMBING_WAY) & network.edge_forward)
    km = float(network.distance_m[row]) / 1000.0
    climbs = [sum(segment.penalty.axis_seconds.values()) for candidate in candidates
              for segment, (way, _, forward) in zip(candidate.segments, edges_of(candidate), strict=True)
              if way == CLIMBING_WAY and forward]

    assert hot["ascent"] == pytest.approx(standard["ascent"])
    assert climbs
    # ルートの区間の秒は軸ごとに0.1秒に丸めて返る。
    assert climbs == pytest.approx([hot["total"] * km] * len(climbs), abs=0.5)
    assert abs(hot["total"] - standard["total"]) * km > 0.5


async def test_the_lens_paints_with_the_users_strength_and_multipliers_like_the_route(client, rough_axis_declared, road_network_root):
    """レンズはルート生成と同じ利用者の値で塗る（ルートの線と周りの道が同じ段で同じ量になる）。つまみ×2は代償を2倍にし、
    無効の軸は総合から外れ、その軸のレンズは無い（404）。"""
    await serve_road_network(road_network_root, road_network(
        WAYS, COORDINATES, bad_ways=(FLAT_ROUGH_WAY,), gradient_of={CLIMBING_WAY: 6.0}))

    standard = await _lens(client, "total")
    doubled = await _lens(client, "total", strength=2.0)
    ascent = await _lens(client, "ascent")
    without_ascent = await _lens(client, "total", disabled_axes='["ascent"]')
    disabled_lens = await client.get(f"/api/region/lens-tiles/ascent/{Z}/{X}/{Y}.pbf",
                                     params={"speed_kmh": ASSUMED_SPEED_KMH, "disabled_axes": '["ascent"]'})

    climb = _key(CLIMBING_WAY)
    assert doubled[climb][LENS_ALONG_LEAF] == pytest.approx(2 * standard[climb][LENS_ALONG_LEAF], abs=2 * STEP)
    assert without_ascent[climb][LENS_ALONG_LEAF] == pytest.approx(
        standard[climb][LENS_ALONG_LEAF] - ascent[climb][LENS_ALONG_LEAF], abs=2 * STEP)
    assert disabled_lens.status_code == 404
    # 知らない軸・壊れた値・上限を越えるつまみは、ルート生成と同じく型の検査で断る（500にしない）。
    for broken in ({"multipliers": '{"nothing": 2}'}, {"multipliers": '{"ascent": "1..2"}'}, {"strength": 99}):
        response = await client.get(f"/api/region/lens-tiles/total/{Z}/{X}/{Y}.pbf", params={"speed_kmh": ASSUMED_SPEED_KMH, **broken})
        assert response.status_code == 422, broken


async def test_the_route_and_the_map_lens_lower_the_forecast_wind_to_the_rider_by_the_same_factor(rough_axis_declared, road_network_root):
    """ルートと地図のレンズは、同じ道で同じ倍率で予報の10mの風を乗り手の高さへ下ろす。どの候補の向かい風の秒も、走った道ごとの
    地図のレンズの値（走った向きの値）に道の長さを掛けたものの和と同じ（違えば、ルートの線と周りの道が同じ道で違う色になる）。
    道ごとに周りを森か水辺にして、道ごとに倍率を変える。"""
    network = road_network(WAYS, COORDINATES, landcover_of={
        way: covered_by("trees_percent" if way % 2 else "water_percent") for way in WAYS})
    departure = datetime.now(JST).replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)
    candidates = (await (await generator_for(road_network_root, network, NORTH_WIND)).generate_via_waypoints(
        at(NODE_OF[0, 1]), [], destination=at(CENTER), max_routes=3, start_time=departure)).candidates
    time_frames = TimeFrameService(Weather(NORTH_WIND), new_frame_cache())
    service = LensService(Weather(NORTH_WIND), new_response_cache(), time_frames)
    frame = await _lens_frame_at(time_frames, departure)
    # 格子はタイルの端をまたぐので、格子のノードを含むタイルを全部取って重ねる。
    lens: dict[str, dict[str, float]] = {}
    for x, y in {tuple(int(v) for v in tile_position(lon, lat, Z)) for lat, lon in COORDINATES.values()}:
        body = await service.lens_tile("headwind", Z, x, y, frame, None, ASSUMED_SPEED_KMH, CostPreference(),
                                       current_model_settings(), _encode)
        assert body is not None
        lens.update(_decoded(body))

    assert candidates
    for candidate in candidates:
        expected, edges = 0.0, edges_of(candidate)
        for way, _, forward in edges:
            (row,) = np.flatnonzero((network.edge_way_id == way) & network.edge_forward)
            expected += lens[_key(way)][LENS_ALONG_LEAF if forward else LENS_AGAINST_LEAF] * float(network.distance_m[row]) / 1000
        assert candidate.penalty.axis_seconds["headwind"] == pytest.approx(expected, abs=(0.05 + STEP) * len(edges))


async def test_an_axis_with_a_scale_paints_bands_cut_by_its_fact_from_green_to_red(client, road_network_root):
    """色の物差し（緑の端・赤の端）を書いた軸の段は、緑から赤までを事実の値で等分した所に境目を置く。地図は
    その斜度の坂・その回数止まる道を、ちょうどその境目の秒で塗る。"""
    replace_cost_axes(AXES.model_copy(update={"effort": {
        **AXES.effort,
        "ascent": AXES.effort["ascent"].model_copy(update={"scale": LensScale(green=0.0, red=10.0)}),
        "stopping": AXES.effort["stopping"].model_copy(update={"scale": LensScale(green=0.0, red=10.0)}),
        ROLLING_AXIS: AXES.effort[ROLLING_AXIS].model_copy(update={"scale": LensScale.model_validate(rolling_scale("asphalt"))}),
    }}))
    with replaced_road_classes(rolling_road_classes(
            road_classes({"surface": classification({"asphalt": []})}), "surface", "asphalt")):
        catalog = (await client.get("/api/cost-axes")).json()
    lens = {axis["axis_id"]: axis["lens"] for axis in catalog["axes"]}
    await serve_road_network(road_network_root, road_network(
        WAYS, COORDINATES, gradient_of={CLIMBING_WAY: 1.0}, stop_density_of={STOPPING_WAY: 1.0}))

    ascent = await _lens(client, "ascent")
    stopping = await _lens(client, "stopping")

    assert ascent[_key(CLIMBING_WAY)][LENS_ALONG_LEAF] == pytest.approx(lens["ascent"]["thresholds"][0], rel=0.02)
    # 止まる所の密度1/kmの道は、漕ぎ出す回数が種類の数ぶん。秒は回数に比例する。
    one_stop = stopping[_key(STOPPING_WAY)][LENS_ALONG_LEAF] / _kickoffs_per_stop()
    assert lens["stopping"]["thresholds"][0] == pytest.approx(one_stop, rel=0.02)


#: 赤の端の秒が、タイルの値の桁の間に落ちる重さ（較正値の1kmあたりの秒を掛けると、小数2桁目より下が端数で残る）。
EDGE_WEIGHT = 0.6192


def _edge_axis(burden: dict):
    return cost_axes(rolling_class="asphalt", burden={"edge": burden})


def _faint_ascent():
    """緑の端（平ら）から赤の端までのどの刻みも、1kmあたりの秒がタイルの値の1刻みの半分に届かない登坂の軸。"""
    axes = cost_axes(rolling_class="asphalt")
    return axes.model_copy(update={"effort": {
        **axes.effort, "ascent": axes.effort["ascent"].model_copy(update={"scale": LensScale(green=0.0, red=0.0001)})}})


@pytest.mark.parametrize("axes, lens_id, key, band", [
    (_edge_axis(linear_burden(BAD_MATERIAL, EDGE_WEIGHT)), "edge", "50-2", -1),
    (_edge_axis({"kind": "categorical", "material": SURFACE_CLASS, "per_km": {"asphalt": 0.0, "gravel": EDGE_WEIGHT}}),
     "edge", "50-2", -1),
    (_faint_ascent(), "ascent", "50-0-3", 0),
], ids=["事実の値が赤の端", "区分が赤の端", "緑の端の近くに刻みが詰まった軸の平らな道"])
async def test_a_road_at_an_end_of_the_scale_is_painted_in_the_band_of_that_end(axes, lens_id, key, band, client, road_network_root):
    """事実の値が赤の端ちょうどの道（数値の材料は赤の端の値、区分の材料は赤の端の区分の道）は一番上の段（一番濃い赤）に、緑の端の
    道はいつも最初の段（緑）に入る。地図は道の値を境目以上の段に入れ、道の値は丸めて配るので、境目が丸めた値とずれると、赤の端の
    道が1つ下の色になり、刻みの詰まった軸では平らな道まで緑でなくなる。"""
    await serve_road_network(road_network_root, _partly_rough_network())
    surface = rolling_road_classes(road_classes({"surface": classification({"asphalt": [], "gravel": []})}), "surface", "asphalt")
    with replaced_road_classes(surface), cost_axes_declared(axes):
        catalog = (await client.get("/api/cost-axes")).json()
        x, y = (int(v) for v in tile_position(*_middle_of_rough_segment(), Z))
        response = await client.get(f"/api/region/lens-tiles/{lens_id}/{Z}/{x}/{y}.pbf", params={"speed_kmh": ASSUMED_SPEED_KMH})
    [thresholds] = [axis["lens"]["thresholds"] for axis in catalog["axes"] if axis["axis_id"] == lens_id]

    assert response.status_code == 200, response.text
    value = _decoded(response.content)[key][LENS_ALONG_LEAF]
    assert bisect.bisect_right(thresholds, value) == range(len(thresholds) + 1)[band], (value, thresholds)


def _kickoffs_per_stop() -> float:
    """止まる所の密度1/km（種類ごと）の道が、1kmで漕ぎ出す回数。"""
    return sum(stop_event("stop", kind, TUNED).kickoffs for kind in POI_COUNT_KINDS)


@pytest.mark.parametrize("z", [Z, 14])
async def test_a_value_on_a_part_of_a_road_is_painted_on_that_part_alone_at_any_zoom(z, rough_axis_declared, road_network_root):
    """道の一部の区間だけが避けたい道なら、どのズームでもその区間だけをその値で塗り、ほかの区間へ薄めない（道1本にまとめると、
    区間の長さで均した値で道全体を塗る）。値の同じ続いた区間は1本につなぐ。"""
    await serve_road_network(road_network_root, _partly_rough_network())
    x, y = (int(v) for v in tile_position(*_middle_of_rough_segment(), z))

    body = await _lens_service(Weather()).lens_tile("rough", z, x, y, None, None, ASSUMED_SPEED_KMH, CostPreference(),
                                                    current_model_settings(), _encode)

    assert body is not None
    burden_seconds = TUNING["cost.burden_seconds_per_km"] * ROUGH_WEIGHT
    assert {key: values[LENS_ALONG_LEAF] for key, values in _decoded(body).items()} == pytest.approx(
        {"50-0-1": 0.0, "50-2": burden_seconds, "50-3": 0.0}, abs=STEP)


def _flat_network(nodes: dict[int, tuple[float, float]], segments: dict[tuple[int, int], tuple[int, int]],
                  forward_rough: bool = False, regulations: NetworkRegulations | None = None):
    """平らな道の道路網。`forward_rough`なら、どの区間も道の向きに走るときだけ避けたい材料が1。`regulations`は区間に当たる交通規制。"""
    return build_road_network(
        nodes, segments, elevation_of=dict.fromkeys(segments, (0.0, 0.0)), regulations=regulations,
        numeric={BAD_MATERIAL: lambda rows: (rows.forward & forward_rough).astype(float),
                 **{material: lambda rows: np.zeros(len(rows.way)) for material in stop_count_material_ids()}},
        categorical={"highway": lambda rows: ["residential"] * len(rows.way)})


async def test_a_road_is_joined_only_where_its_colour_and_direction_stay_the_same(rough_axis_declared, road_network_root):
    """レンズのタイルは、色の元の値も道の向きも同じ区間だけをつなぐ——向きの違う区間までつなぐと、つづら折りで地図が走行方位で
    選ぶ辿る向きが区間の向きと食い違う。東へ1区間、北へ2区間の平らな道は、東の区間と北の2区間に分かれ、それぞれの向きを持つ。"""
    lat, lon = COORDINATES[CENTER]
    await serve_road_network(road_network_root, _flat_network(
        {700 + i: point for i, point in enumerate(
            [(lat, lon), (lat, round(lon + 0.001, 7)), (round(lat + 0.001, 7), round(lon + 0.001, 7)),
             (round(lat + 0.002, 7), round(lon + 0.001, 7))])},
        {(70, 0): (700, 701), (70, 1): (701, 702), (70, 2): (702, 703)}))

    body = await _lens_service(Weather()).lens_tile("rough", Z, X, Y, None, None, ASSUMED_SPEED_KMH, CostPreference(),
                                                    current_model_settings(), _encode)

    assert body is not None
    assert {key: values[ROAD_BEARING_LEAF] for key, values in _decoded(body).items()} == pytest.approx(
        {"70-0": 90.0, "70-1-2": 0.0}, abs=0.1)


def _closed_by_day_network(hit_segment=(0, 0), hit_forward=(0, 1)):
    """格子の真ん中から東へ2区間の平らな道60。区間`hit_segment`の向き`hit_forward`（1は道の向き、0は逆向き）に1件ずつ、
    昼（8〜20時）だけ効く自転車も対象の一方通行が当たる。既定は区間0の両方の向き。"""
    lat, lon = COORDINATES[CENTER]
    daytime = RegulationSlot(True, hours_from=8 * 60, hours_to=20 * 60).as_values()
    n = len(hit_forward)
    return _flat_network(
        {600 + i: (lat, round(lon + i * 0.001, 7)) for i in range(3)}, {(60, i): (600 + i, 601 + i) for i in range(2)},
        regulations=NetworkRegulations(
            regulation_count=n, regulation_kind=np.full(n, REGULATION_KINDS.index(RegulationKind.ONE_WAY)),
            hit_way=np.full(n, 60), hit_segment=np.array(hit_segment, dtype=np.int64), hit_regulation=np.arange(n),
            hit_forward=np.array(hit_forward), slot_regulation=np.arange(n), slot_values=np.array([daytime] * n, dtype=np.int16)))


async def _day_and_night(client) -> tuple[str, str]:
    """路面タイルのコマのうち、昼（8〜20時）のものと夜のものの印。"""
    response = await client.get("/api/region/time-frames")
    assert response.status_code == 200, response.text
    hours = {frame["key"]: datetime.fromisoformat(frame["start"]).hour for frame in response.json()["road_surface"]}
    return (next(key for key, hour in hours.items() if 8 <= hour < 20),
            next(key for key, hour in hours.items() if not 8 <= hour < 20))


async def test_a_road_closed_both_ways_is_left_unpainted_in_the_frames_the_map_draws_it_impassable(
        client, override_dependency, rough_axis_declared, road_network_root):
    """両向きとも規制で塞がる区間は、路面タイルがそのコマで通れない道として描くので、レンズはそのコマで値を載せない
    （塗ると、生成が通らない道を通れる道の色で示す）。規制の効かない夜のコマと、コマを選ばない地図では、道の2区間をつないで塗る。
    コマごとに同じタイルを引き、前のコマの持ちを返さないことも見る。"""
    _serve_weather(override_dependency, Weather())
    await serve_road_network(road_network_root, _closed_by_day_network())
    day, night = await _day_and_night(client)

    async def seen(frame: str | None) -> set[str]:
        painted = await _lens(client, "rough", **({} if frame is None else {"road_surface_frame": frame}))
        return {key for key, values in painted.items() if values}

    assert [await seen(frame) for frame in (None, night, day)] == [{"60-0-1"}, {"60-0-1"}, {"60-1"}]


async def test_a_road_closed_one_way_shows_only_the_direction_the_route_takes_in_the_frames_it_is_closed(
        client, override_dependency, rough_axis_declared, road_network_root):
    """片向きだけ規制で塞がる道は、塞がるコマでは、レンズが塞がれた向きの値を出さない（出すと、ルートが辿らない向きを
    通れる向きと同じ色で示す）。道の向き（東へ）だけが昼に塞がる道を、昼・夜・コマを選ばない地図で見る。"""
    _serve_weather(override_dependency, Weather())
    await serve_road_network(road_network_root, _closed_by_day_network(hit_segment=(0, 1), hit_forward=(1, 1)))
    day, night = await _day_and_night(client)

    async def seen(frame: str | None) -> set[str]:
        painted = await _lens(client, "rough", **({} if frame is None else {"road_surface_frame": frame}))
        return set(painted["60-0-1"]) - {ROAD_BEARING_LEAF}

    both = {LENS_ALONG_LEAF, LENS_AGAINST_LEAF}
    assert [await seen(frame) for frame in (None, night, day)] == [both, both, {LENS_AGAINST_LEAF}]


class _NoForecast(Weather):
    """予報を読めない天気（同期していない・置き場が壊れた）。"""

    def get_weather_forecast_lattice(self, bbox):
        raise MsmUnavailableError("未同期")

    async def get_forecast_times(self, version):
        raise MsmUnavailableError("未同期")


@pytest.mark.parametrize(("lens_id", "status_code"), [("ascent", 200), ("headwind", 503)])
async def test_without_the_forecast_the_map_paints_only_the_lenses_that_do_not_depend_on_the_wind(
        lens_id, status_code, client, override_dependency, rough_axis_declared, road_network_root):
    """予報を読めなくても、風に依らないレンズ（坂）は塗り、風に依るレンズは無風で塗らずに断る。"""
    _serve_weather(override_dependency, _NoForecast())
    await serve_road_network(road_network_root, road_network(WAYS, COORDINATES))

    response = await client.get(f"/api/region/lens-tiles/{lens_id}/{Z}/{X}/{Y}.pbf", params={"speed_kmh": ASSUMED_SPEED_KMH})

    assert response.status_code == status_code, response.text


async def test_a_new_road_network_generation_paints_its_own_roads(client, rough_axis_declared, road_network_root):
    """道路網が作り直されたら、同じタイルでも新しい網の道で塗る。前の網のタイルの区間を引き続けると、増えた道が地図で
    塗られない。増やす道は番号が一番大きく、網の行の末尾に載る（前の網の行の範囲の外）。"""
    new_way, new_node = max(WAYS) + 1, max(COORDINATES) + 1
    lat, lon = COORDINATES[CENTER]
    await serve_road_network(road_network_root, road_network(WAYS, COORDINATES))
    assert _key(new_way) not in await _lens(client, "total")

    await serve_road_network(road_network_root, road_network(
        {**WAYS, new_way: (CENTER, new_node)}, {**COORDINATES, new_node: (lat, lon + 0.001)}))

    assert _key(new_way) in await _lens(client, "total")


@pytest.mark.parametrize("ends_after_the_frame", [True, False], ids=["最新のrunの中の時刻", "最新のrunの終わりから先の時刻"])
async def test_the_lens_frame_tells_that_it_paints_the_wind_of_a_previous_run(
        client, override_dependency, ends_after_the_frame):
    """配信元が新しいrunを出さない間も前に出たrunの風で塗り、画面が但し書きを出せるよう、そのコマにrunの終わりの時刻を載せる
    （どのタイルも同じ予報から引くので、コマで配る）。"""
    next_hour = datetime.now(JST).replace(minute=0, second=0, microsecond=0, tzinfo=None) + timedelta(hours=1)
    latest_run_end = next_hour + timedelta(hours=1) if ends_after_the_frame else next_hour
    _serve_weather(override_dependency, Weather(replace(CALM, latest_run_end=latest_run_end)))

    response = await client.get("/api/region/time-frames")

    assert response.status_code == 200, response.text
    [frame] = [frame for frame in response.json()["lens"] if frame["key"].endswith(f"{next_hour:%Y%m%d%H}")]
    assert frame["wind_previous_run_from"] == (None if ends_after_the_frame else f"{next_hour:%Y-%m-%dT%H:%M}")


async def test_each_road_carries_the_direction_from_its_start_to_its_end(client, rough_axis_declared, road_network_root):
    """地図の向きで辿る向きを選ぶ値（道の向き）は、道の始点から終点を見た向き。201は南から北へ、103は西から東へ向く。"""
    await serve_road_network(road_network_root, road_network(WAYS, COORDINATES))

    total = await _lens(client, "total")

    assert total[_key(CLIMBING_WAY)][ROAD_BEARING_LEAF] == pytest.approx(0.0, abs=0.1)
    assert total[_key(FLAT_ROUGH_WAY)][ROAD_BEARING_LEAF] == pytest.approx(90.0, abs=0.1)


async def test_the_lens_does_not_paint_a_road_the_route_never_takes(client, rough_axis_declared, road_network_root):
    """生成が通らない道（0次ハードフィルタ。ここでは高速道路）はレンズのタイルに載せない——載せると、走れない道を負荷の色で塗る。"""
    await serve_road_network(road_network_root, road_network(WAYS, COORDINATES))
    way = min(int(key.split("-")[0]) for key in await _lens(client, "total"))

    await serve_road_network(road_network_root, road_network(WAYS, COORDINATES, motorway_ways=[way]))

    assert _key(way) not in await _lens(client, "total")


async def test_a_tile_without_roads_paints_nothing(client, rough_axis_declared, road_network_root):
    """道の無いタイル（取込範囲の中の海・道の無い山）は、値の無い応答を返す。落ちると、地図がその場所の要求を失敗として扱う。"""
    await serve_road_network(road_network_root, road_network(WAYS, COORDINATES))
    lat, lon = COORDINATES[NORTH_EAST]
    x, y = (int(v) for v in tile_position(lon + 0.05, lat + 0.05, 14))

    response = await client.get(f"/api/region/lens-tiles/total/14/{x}/{y}.pbf", params={"speed_kmh": ASSUMED_SPEED_KMH})

    assert response.status_code == 200, response.text
    assert _decoded(response.content) == {}


async def test_an_unknown_lens_has_nothing_to_paint(client, road_network_root, rough_axis_declared):
    await serve_road_network(road_network_root, road_network(WAYS, COORDINATES))

    unknown = await client.get(f"/api/region/lens-tiles/nothing/{Z}/{X}/{Y}.pbf", params={"speed_kmh": ASSUMED_SPEED_KMH})

    assert unknown.status_code == 404


async def test_the_same_request_is_answered_from_the_kept_response_until_an_input_changes(
        client, override_dependency, monkeypatch, rough_axis_declared, road_network_root):
    """同じ入力の2回目は持ちから返し、値を変える入力（利用者の値・軸の定義）が変われば求め直す。定義を差し替えても前の持ちを
    返すと、管理APIで直した重さが地図に出ない。"""
    responses = new_response_cache()
    override_dependency(dependencies.get_lens_service, lambda: _lens_service(Weather(), responses))
    await serve_road_network(road_network_root, road_network(WAYS, COORDINATES, bad_ways=(FLAT_ROUGH_WAY,)))
    calls = record_external_calls(monkeypatch, lens_service)

    first = await _lens(client, "rough")
    second = await _lens(client, "rough")
    doubled = await _lens(client, "rough", strength=2.0)
    replace_cost_axes(cost_axes(burden={"rough": linear_burden(BAD_MATERIAL, 2 * ROUGH_WEIGHT)}))
    heavier = await _lens(client, "rough")

    assert [call.fields["cache"] for call in calls] == ["miss", "hit", "miss", "miss"]
    assert second == first
    rough = _key(FLAT_ROUGH_WAY)
    assert doubled[rough][LENS_ALONG_LEAF] == pytest.approx(2 * first[rough][LENS_ALONG_LEAF], abs=2 * STEP)
    assert heavier[rough][LENS_ALONG_LEAF] == pytest.approx(2 * first[rough][LENS_ALONG_LEAF], abs=2 * STEP)


async def test_the_same_frame_of_the_forecast_shares_the_kept_response(
        client, override_dependency, monkeypatch, rough_axis_declared, road_network_root):
    """風に依るレンズは、予報の同じコマの要求どうしで持ちを分け合い、別のコマでは求め直す。"""
    _serve_weather(override_dependency, Weather(NORTH_WIND))
    await serve_road_network(road_network_root, road_network(WAYS, COORDINATES))
    frames = [await _lens_frame(client, hours) for hours in (1, 1, 2)]
    calls = record_external_calls(monkeypatch, lens_service)

    for frame in frames:
        response = await client.get(f"/api/region/lens-tiles/headwind/{Z}/{X}/{Y}.pbf",
                                    params={"speed_kmh": ASSUMED_SPEED_KMH, "frame": frame})
        assert response.status_code == 200, response.text

    assert [call.fields["cache"] for call in calls] == ["miss", "hit", "miss"]


async def test_a_frame_starting_halfway_between_two_hours_paints_and_keeps_the_later_hour(
        client, override_dependency, monkeypatch, clock, rough_axis_declared, road_network_root):
    """ちょうど2つの正時の中間に始まるコマは、後の正時の風で塗り、今の正時のコマとは持ちを分ける。持ちの鍵が塗る風と違う正時へ
    寄せると、そのコマに今の風で塗った持ちを返す。"""
    now = datetime(2026, 12, 8, 9, 10)
    clock.move_to(now.replace(tzinfo=JST))
    blowing = np.array(CALM.times) >= now.replace(minute=0) + timedelta(hours=1)
    _serve_weather(override_dependency, Weather(replace(CALM, speed_ms=np.where(blowing, 6.0, 0.0) * np.ones_like(CALM.speed_ms))))
    await serve_road_network(road_network_root, road_network(WAYS, COORDINATES))
    halfway = await _lens_frame(client, 1)
    calls = record_external_calls(monkeypatch, lens_service)

    tiles = []
    for frame in (None, halfway):
        response = await client.get(f"/api/region/lens-tiles/headwind/{Z}/{X}/{Y}.pbf",
                                    params={"speed_kmh": ASSUMED_SPEED_KMH, **({"frame": frame} if frame else {})})
        assert response.status_code == 200, response.text
        tiles.append(_decoded(response.content))

    assert [call.fields["cache"] for call in calls] == ["miss", "miss"]
    assert tiles[0] != tiles[1]


async def test_a_replaced_forecast_paints_the_wind_anew(
        client, override_dependency, monkeypatch, rough_axis_declared, road_network_root):
    """同期が予報を入れ替えたら、風に依るレンズは前の予報で塗った持ちを返さずに求め直す。"""
    weather = Weather(NORTH_WIND)
    _serve_weather(override_dependency, weather)
    await serve_road_network(road_network_root, road_network(WAYS, COORDINATES))
    calls = record_external_calls(monkeypatch, lens_service)

    for version in ("fake", "fake", "replaced"):
        weather.version = version
        response = await client.get(f"/api/region/lens-tiles/headwind/{Z}/{X}/{Y}.pbf", params={"speed_kmh": ASSUMED_SPEED_KMH})
        assert response.status_code == 200, response.text

    assert [call.fields["cache"] for call in calls] == ["miss", "hit", "miss"]


async def test_a_frame_of_a_replaced_forecast_is_refused(client, override_dependency, rough_axis_declared, road_network_root):
    """予報が入れ替わる前のコマの印は断り、画面はコマの一覧を読み直してから求め直す（前の予報の版の風で塗らない）。"""
    _serve_weather(override_dependency, Weather(NORTH_WIND))
    await serve_road_network(road_network_root, road_network(WAYS, COORDINATES))
    replaced = (await _lens_frame(client, 1)).replace("fake-", "replaced-")

    response = await client.get(f"/api/region/lens-tiles/headwind/{Z}/{X}/{Y}.pbf",
                                params={"speed_kmh": ASSUMED_SPEED_KMH, "frame": replaced})

    assert response.status_code == 409

