"""気象庁MSM（メソ数値予報モデル）の予報値をローカルの`.om`ファイルから読む。

Open-MeteoがAWS Open Data経由で公開している前処理済みMSM（CC-BY-4.0）を定期的に
ローカルへ同期し、読み出しはファイルから直接行う。予報の参照ごとに外部APIを叩かない
ため、レート制限・クォータの制約を受けない。

配信元は変数ごとに「チャンク」（一定時間ぶんを1ファイルにまとめたもの。日本全域・
`chunk_time_length`時間）を持ち、最新runの内容は現在時刻を含むチャンクへ随時書き込まれる。
格子の幾何・チャンクの長さ・データの終端はすべて配信元の`static/meta.json`から取得し、
このモジュールに定数として書き写さない（配信元の変更がエラーにならないまま静かに
誤った値へ化けることを防ぐ）。
"""

import asyncio
import hashlib
import json
import logging
import re
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Protocol

import httpx
import numpy as np
from omfiles import OmFileReader

from app.domain.time_zone import JST, as_series_time
from app.config import settings
from app.domain.msm import MsmGrid, MsmGridPoints, MsmThinnedPoints
from app.domain.weather_elements import MSM_FORECAST_HOURS
from app.domain.wind import ForecastTimes
from app.infrastructure.data_paths import DATA_DIR
from app.infrastructure.debug_log import log_external_call
from app.infrastructure.http_client import UpstreamNotFound, fetch_upstream

logger = logging.getLogger("ridecompass.msm_client")

#: 本番の読み手はこのファイルだけだが、テストがディスク（プロセス境界）の置き場を一時ディレクトリへ差し替えるために公開する
#: （testing.md「確かめる高さ」の (c)）。
MSM_DIR = DATA_DIR / "msm"
# 置き場の中の名前。パスはチャンク（`_chunk_path`）と同じく、使うたびに`MSM_DIR`から作る。
_META_FILE_NAME = "meta.json"
_ETAGS_FILE_NAME = "etags.json"


@dataclass(frozen=True)
class MsmGridPointSeries:
    """格子点ごとの予報の時系列。値は格子点の値のままで、値の配列はどれも[点の数, 時刻数]。"""

    times: list[datetime]
    #: 値を読んだ格子点（格子の中の番号・位置）。
    points: MsmGridPoints
    wind_u_ms: np.ndarray
    wind_v_ms: np.ndarray
    #: 地上2mの気温[℃]。
    temperature_c: np.ndarray
    #: 最新のrunの予報の終わり（`times`と同じ形の時刻、この時刻を含まない）。この時刻から先の値は前に出たrunのもの。
    latest_run_end: datetime


@dataclass(frozen=True)
class MsmGridPointWeatherSeries:
    """格子点ごとの風・降水・気温の予報の時系列。値は格子点の値のままで、値の配列はどれも[点の数, 時刻数]。"""

    times: list[datetime]
    points: MsmGridPoints
    wind_u_ms: np.ndarray
    wind_v_ms: np.ndarray
    #: その時刻までの1時間の降水量[mm]。
    precipitation_mm: np.ndarray
    #: 地上2mの気温[℃]。
    temperature_c: np.ndarray
    #: 最新のrunの予報の終わり（`MsmGridPointSeries.latest_run_end`）。
    latest_run_end: datetime


@dataclass(frozen=True)
class MsmWeatherGridSeries:
    """間引いた格子点ごとの風と降水の予報の時系列。値は格子点の値のままで、値の配列はどれも[点の数, 時刻数]。"""

    times: list[datetime]
    points: MsmThinnedPoints
    wind_u_ms: np.ndarray
    wind_v_ms: np.ndarray
    #: その時刻までの1時間の降水量[mm]。
    precipitation_mm: np.ndarray
    #: 最新のrunの予報の終わり（`MsmGridPointSeries.latest_run_end`）。
    latest_run_end: datetime


# 同期・読み出しの対象変数（配信元の変数名 → 読み出しの結果の項目）。増やすと同期量がそのぶん
# 増えるため、実際に消費するものだけを並べる。
FORECAST_VARIABLES: dict[str, str] = {
    "wind_u_component_10m": "wind_u_ms",
    "wind_v_component_10m": "wind_v_ms",
    "precipitation": "precipitation_mm",
    "temperature_2m": "temperature_c",
}
# 風の2つの変数（下の読み出しの変数の組が共に持つ）。
_WIND_VARIABLES = ("wind_u_component_10m", "wind_v_component_10m")
# 格子のまとまりの読み出し（走行の模型の風と気温）が読む変数。
_WIND_AND_TEMPERATURE_VARIABLES = (*_WIND_VARIABLES, "temperature_2m")
# 間引いた格子点の読み出しが読む変数。
_WIND_AND_PRECIPITATION_VARIABLES = (*_WIND_VARIABLES, "precipitation")


class MsmUnavailableError(RuntimeError):
    """同期がまだ済んでいない・データが古すぎる等でMSMを読めない状態。"""


def _chunk_path(variable: str, chunk_number: int) -> Path:
    return MSM_DIR / variable / f"chunk_{chunk_number}.om"


def _load_json(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def forecast_version() -> str:
    """置き場の予報の版。同期が予報を入れ替えると変わる（入れ替えの最後に書くメタ情報とETagの中身から決める）。"""
    digest = hashlib.sha1()
    for name in (_META_FILE_NAME, _ETAGS_FILE_NAME):
        try:
            digest.update((MSM_DIR / name).read_bytes())
        except FileNotFoundError:
            pass
        digest.update(b"\x1f")
    return digest.hexdigest()[:12]


#: 配信元のメタ情報がrun更新間隔を持たない（使えない値の）ときに使う間隔。
DEFAULT_UPDATE_INTERVAL_SECONDS = 3 * 60 * 60


def _update_interval_seconds_from(meta: dict) -> int:
    value = meta.get("update_interval_seconds")
    return int(value) if isinstance(value, (int, float)) and value > 0 else DEFAULT_UPDATE_INTERVAL_SECONDS


# 配信が止まったと見なす境目は「公開の更新を何本連続で落としたか」。間隔そのものは
# 配信元のメタ情報（update_interval_seconds）から取るため、ここに時間数は書かない。
_MISSED_PUBLICATIONS_UNTIL_STALE = 2
# 予報終端が現在時刻へ追いつくとルート評価の風が読めなくなる（MsmUnavailableError）。
# 実害が出る前に気づけるよう、半日ぶんの余裕を切ったところで発報する。
_SHORT_HORIZON_THRESHOLD_HOURS = 12


@dataclass(frozen=True)
class MsmFreshness:
    """配信元メタ情報から見た同期の鮮度。

    配信が生きているかどうかは`publish_age_hours`（最新runが公開された時刻からの経過）で
    見る。`run_age_hours`はrun初期時刻からの経過で、公開遅れのぶんだけ常に大きく、しかも
    次のrunが公開されるまで伸び続けるため、これで判定すると正常時にも境目を越える。
    """

    last_run_at: datetime
    last_publish_at: datetime
    data_end_at: datetime
    run_age_hours: float
    publish_age_hours: float
    remaining_hours: float
    stale_threshold_hours: float

    @property
    def run_is_stale(self) -> bool:
        return self.publish_age_hours >= self.stale_threshold_hours

    @property
    def horizon_is_short(self) -> bool:
        return self.remaining_hours < _SHORT_HORIZON_THRESHOLD_HOURS

    @property
    def is_healthy(self) -> bool:
        return not (self.run_is_stale or self.horizon_is_short)


def freshness_from_meta(meta: dict, now: datetime | None = None) -> MsmFreshness | None:
    """メタ情報から鮮度を組み立てる。必要な項目が欠けていればNone。"""
    try:
        last_run_at = datetime.fromtimestamp(int(meta["last_run_initialisation_time"]), JST)
        data_end_at = datetime.fromtimestamp(int(meta["data_end_time"]), JST)
    except (KeyError, TypeError, ValueError):
        return None
    try:
        last_publish_at = datetime.fromtimestamp(int(meta["last_run_availability_time"]), JST)
    except (KeyError, TypeError, ValueError):
        # 公開時刻を配ってこない配信元では、run初期時刻を代わりに使う（公開遅れのぶん
        # 早く発報する側に倒れる）。
        last_publish_at = last_run_at
    interval_hours = _update_interval_seconds_from(meta) / 3600
    current = now or datetime.now(JST)
    return MsmFreshness(
        last_run_at=last_run_at,
        last_publish_at=last_publish_at,
        data_end_at=data_end_at,
        run_age_hours=(current - last_run_at).total_seconds() / 3600,
        publish_age_hours=(current - last_publish_at).total_seconds() / 3600,
        remaining_hours=(data_end_at - current).total_seconds() / 3600,
        stale_threshold_hours=interval_hours * _MISSED_PUBLICATIONS_UNTIL_STALE,
    )


def freshness() -> MsmFreshness | None:
    """同期済みメタ情報から見た現在の鮮度。未同期ならNone。"""
    return freshness_from_meta(_load_json(MSM_DIR / _META_FILE_NAME))


def warn_if_stale(freshness_value: MsmFreshness | None) -> None:
    """配信が止まっている兆候をWARNINGで出す。

    同期そのものは成功しても（配信元が新しいrunを出していなければETagで304になり）
    「更新が来ていない」ことは件数からは分からない。アプリは古い予報を静かに配り続け、
    予報終端が現在時刻へ追いついた瞬間に初めてルート評価の風が読めなくなる。
    """
    if freshness_value is None:
        logger.warning("MSMのメタ情報を読めないため鮮度を判定できません")
        return
    if freshness_value.run_is_stale:
        logger.warning(
            "MSMの新しいrunが公開されていません 最新runの公開=%s 経過=%.1f時間 しきい値=%.1f時間",
            freshness_value.last_publish_at.strftime("%Y-%m-%d %H:%M"),
            freshness_value.publish_age_hours,
            freshness_value.stale_threshold_hours,
        )
    if freshness_value.horizon_is_short:
        logger.warning(
            "MSMの予報が尽きかけています 予報終端=%s 残り=%.1f時間 しきい値=%d時間",
            freshness_value.data_end_at.strftime("%Y-%m-%d %H:%M"),
            freshness_value.remaining_hours,
            _SHORT_HORIZON_THRESHOLD_HOURS,
        )


def _chunk_number(timestamp: int, chunk_hours: int) -> int:
    return int(timestamp // 3600) // chunk_hours


async def _fetch_meta(client: httpx.AsyncClient) -> dict:
    url = f"{settings.msm_base_url}/static/meta.json"
    with log_external_call("msm:meta") as fields:
        response = await client.get(url)
        response.raise_for_status()
        meta = response.json()
        fields["result"] = "ok"
        fields["status"] = response.status_code
        return meta


async def _download_chunk(
    client: httpx.AsyncClient, variable: str, chunk_number: int, etags: dict, *, required: bool,
) -> Path | None | UpstreamNotFound:
    """1チャンクを取得し、置き場のチャンクの隣の一時ファイルへ書いてそのパスを返す。配信元の内容が前回と同じなら（304）
    何もせずNoneを返す。配信元にまだ無ければ（新しいrunが出ない間の、窓の終わりのチャンク）`UPSTREAM_NOT_FOUND`で、
    `required`のチャンクなら`MsmUnavailableError`。置き場のチャンクを置き換えるのは呼び出し側（`refresh`）。"""
    path = _chunk_path(variable, chunk_number)
    key = f"{variable}/{chunk_number}"
    headers = {}
    etag = etags.get(key)
    if etag is not None and path.exists():
        headers["If-None-Match"] = etag

    url = f"{settings.msm_base_url}/{variable}/chunk_{chunk_number}.om"
    with log_external_call("msm:chunk", variable=variable, chunk=chunk_number) as fields:
        response = await fetch_upstream(client, url, fields, headers)
        if isinstance(response, UpstreamNotFound):
            if required:
                raise MsmUnavailableError(f"MSMの配信元に今を含むチャンクがありません: {variable}/chunk_{chunk_number}")
            return response
        if response.status_code == httpx.codes.NOT_MODIFIED:
            fields["cache"] = "hit"
            return None
        fields["cache"] = "miss"
        fields["bytes"] = len(response.content)

    temporary = path.with_suffix(".om.tmp")

    def write() -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary.write_bytes(response.content)

    await asyncio.to_thread(write)
    if response.headers.get("ETag"):
        etags[key] = response.headers["ETag"]
    return temporary


def _write_json(path: Path, payload: dict) -> None:
    """読み出しのスレッドに書きかけを読ませないよう、隣の一時ファイルへ書いてから置き換える。"""
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(json.dumps(payload), encoding="utf-8")
    temporary.replace(path)


def _prune(keep: set[Path]) -> None:
    """使わなくなったチャンクを消す。1ファイル十数MBのため放置すると増え続ける。

    `FORECAST_VARIABLES`から外した変数のチャンクも消すため、変数の一覧ではなく置き場の全ディレクトリを見る。
    """
    if not MSM_DIR.is_dir():
        return
    for path in MSM_DIR.glob("*/chunk_*.om"):
        if path not in keep:
            path.unlink(missing_ok=True)


async def refresh(client: httpx.AsyncClient) -> int:
    """配信元と同期する。実際に取得したファイル数を返す。

    現在時刻から`domain/weather_elements.py: MSM_FORECAST_HOURS`先までを覆うチャンク（通常1〜2個）を変数ごとに取得する。
    内容が変わっていないチャンクはETagによる条件付きGETで転送自体が起きない。
    今を含むチャンクより先で配信元にまだ無いもの（新しいrunが出ない間）は置かない。今を含むチャンクが無ければ失敗する。
    """
    meta = await _fetch_meta(client)
    chunk_hours = int(meta["chunk_time_length"])
    now = int(time.time())
    # 両端のチャンクだけを取る。配信元のチャンクは予報窓より長いため間は無いが、チャンクが
    # 予報窓より短くなると間のチャンクを取らず、読み出しはそこで値が尽きたと見なす。
    horizon_end = now + MSM_FORECAST_HOURS * 3600
    now_chunk = _chunk_number(now, chunk_hours)
    chunk_numbers = sorted({now_chunk, _chunk_number(horizon_end, chunk_hours)})

    etags = _load_json(MSM_DIR / _ETAGS_FILE_NAME)
    keep: set[Path] = set()
    valid: set[str] = set()
    # 取れたチャンクは全部が揃うまで置き場へ入れない——途中の1つで失敗したときに入れておくと、次に同期が済むまで
    # 変数ごとに別のrunを読み（風の東西と南北の成分が別のrunになる等）、実在しない値になる。
    staged: list[tuple[Path, Path]] = []
    try:
        for variable in FORECAST_VARIABLES:
            for chunk_number in chunk_numbers:
                temporary = await _download_chunk(
                    client, variable, chunk_number, etags, required=chunk_number == now_chunk,
                )
                if isinstance(temporary, UpstreamNotFound):
                    continue
                path = _chunk_path(variable, chunk_number)
                keep.add(path)
                valid.add(f"{variable}/{chunk_number}")
                if temporary is not None:
                    staged.append((temporary, path))
    except BaseException:
        for temporary, _ in staged:
            temporary.unlink(missing_ok=True)
        raise

    def install() -> None:
        for temporary, path in staged:
            temporary.replace(path)
        MSM_DIR.mkdir(parents=True, exist_ok=True)
        _write_json(MSM_DIR / _META_FILE_NAME, meta)
        # 消したチャンクのETagが残ると、次に同じ番号を引いたとき「変更なし」と誤判定して
        # 存在しないファイルを読みに行くため、保持するチャンクぶんだけを残す。
        _write_json(MSM_DIR / _ETAGS_FILE_NAME, {k: v for k, v in etags.items() if k in valid})
        _prune(keep)

    await asyncio.to_thread(install)
    downloaded = len(staged)

    current = freshness_from_meta(meta, now=datetime.fromtimestamp(now, JST))
    if current is not None:
        logger.info(
            "MSM同期完了 取得=%d件 最新run=%s 予報終端=%s 残り=%.1f時間",
            downloaded,
            current.last_run_at.strftime("%Y-%m-%d %H:%M"),
            current.data_end_at.strftime("%Y-%m-%d %H:%M"),
            current.remaining_hours,
        )
    warn_if_stale(current)
    return downloaded


def _synced_chunk_path(variable: str, chunk_number: int) -> Path:
    path = _chunk_path(variable, chunk_number)
    if not path.exists():
        raise MsmUnavailableError(f"MSMのチャンクが未同期です: {path.name}")
    return path


class _Selection(Protocol):
    """全体格子から切り出す範囲。"""

    @property
    def lat_slice(self) -> slice: ...

    @property
    def lon_slice(self) -> slice: ...


def _read_block(variable: str, chunk_number: int, selection: _Selection, t0: int, t1: int) -> np.ndarray:
    with OmFileReader(str(_synced_chunk_path(variable, chunk_number))) as reader:
        block = np.asarray(reader[selection.lat_slice, selection.lon_slice, t0:t1], dtype=np.float64)
    return block


# 配信元メタ情報のcrs_wktが持つ範囲指定。WKTのBBOXは南・西・北・東の順に並ぶ。
_BBOX_PATTERN = re.compile(r"BBOX\[\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\]")


def _grid_from_meta(meta: dict, n_lat: int, n_lon: int) -> MsmGrid:
    match = _BBOX_PATTERN.search(meta["crs_wkt"])
    if match is None:
        raise ValueError("crs_wktにBBOXがありません")
    south, west, north, east = (float(value) for value in match.groups())
    return MsmGrid.from_bbox_and_shape((south, west, north, east), n_lat, n_lon)


def _read_sync[S: _Selection](
    select: Callable[[MsmGrid], S],
    extract: Callable[[S, np.ndarray], np.ndarray],
    variables: tuple[str, ...],
    now: int,
) -> tuple[S, list[datetime], dict[str, np.ndarray], datetime]:
    """`now`の正時から`domain/weather_elements.py: MSM_FORECAST_HOURS`時間ぶんの`variables`を、格子から`select`で
    選んだ範囲について読む。`extract`は切り出した部分ブロック（形状[緯度, 経度, 時刻]）から[点の数, 時刻数]の値を
    取り出す。戻り値の値は`FORECAST_VARIABLES`の項目ごとで、最後は最新のrunの予報の終わり（系列の時刻の形）。

    読むのは最新のrunの終わり（メタ情報の`data_end_time`）までではなく、チャンクに値のある時刻まで。配信元のチャンクは
    最新のrunの終わりより先にも、前に出た長いrunの値を持つ（新しいrunが出ない間も、それが尽きるまでは読める）。
    値の無い時刻は、読んだ範囲の値が全部欠けている（NaN）ことか、2つ目以降のチャンクが置き場に無いことで見分け、
    その時刻から先を捨てる。"""
    meta = _load_json(MSM_DIR / _META_FILE_NAME)
    if not meta:
        raise MsmUnavailableError("MSMのメタ情報が未同期です")
    chunk_hours = int(meta["chunk_time_length"])

    start = (now // 3600) * 3600
    end = start + MSM_FORECAST_HOURS * 3600

    # 形状は実データから読む（緯度・経度方向の格子点数を定数として持たないため）。
    sample_path = _synced_chunk_path(variables[0], _chunk_number(start, chunk_hours))
    with OmFileReader(str(sample_path)) as reader:
        n_lat, n_lon = int(reader.shape[0]), int(reader.shape[1])
    selection = select(_grid_from_meta(meta, n_lat, n_lon))

    series: dict[str, list[np.ndarray]] = {variable: [] for variable in variables}
    times: list[datetime] = []
    cursor = start
    while cursor < end:
        chunk_number = _chunk_number(cursor, chunk_hours)
        if cursor > start and not all(_chunk_path(variable, chunk_number).exists() for variable in variables):
            break
        chunk_begin = chunk_number * chunk_hours * 3600
        t0 = (cursor - chunk_begin) // 3600
        t1 = min((end - chunk_begin) // 3600, chunk_hours)
        for variable in variables:
            series[variable].append(extract(selection, _read_block(variable, chunk_number, selection, t0, t1)))
        times.extend(
            as_series_time(datetime.fromtimestamp(chunk_begin + hour * 3600, JST)) for hour in range(t0, t1)
        )
        cursor = chunk_begin + t1 * 3600

    values = {FORECAST_VARIABLES[variable]: np.concatenate(parts, axis=1) for variable, parts in series.items()}
    missing = np.logical_or.reduce([np.isnan(value).all(axis=0) for value in values.values()])
    available = int(np.argmax(missing)) if missing.any() else len(times)
    if available == 0:
        raise MsmUnavailableError("MSMの予報データに現在時刻の値がありません")
    latest_run_end = as_series_time(datetime.fromtimestamp(int(meta["data_end_time"]), JST))
    return (
        selection, times[:available], {item: value[:, :available] for item, value in values.items()}, latest_run_end,
    )


def _read_logged[S: _Selection](
    select: Callable[[MsmGrid], S],
    extract: Callable[[S, np.ndarray], np.ndarray],
    variables: tuple[str, ...],
    now: int,
) -> tuple[S, list[datetime], dict[str, np.ndarray], datetime]:
    """`_read_sync`を回し、読みを記録する（ファイルを同期で読むので、イベントループの外で呼ぶ）。

    同期が済んでいない・現在時刻にどのrunの値も無い・置き場のファイルが読めない（壊れたメタ情報・チャンク）・
    地点が格子の外にある場合は`MsmUnavailableError`。
    """
    with log_external_call("msm:read", hours=MSM_FORECAST_HOURS) as fields:
        fields["cache"] = "hit"
        try:
            result = _read_sync(select, extract, variables, now)
        except (OSError, ValueError, KeyError) as exc:
            raise MsmUnavailableError(f"MSMの置き場を読めません: {exc!r}") from exc
        _, times, values, _ = result
        fields["result"] = "ok"
        fields["locations"] = len(next(iter(values.values())))
        fields["times"] = len(times)
        return result


async def _read[S: _Selection](
    select: Callable[[MsmGrid], S],
    extract: Callable[[S, np.ndarray], np.ndarray],
    variables: tuple[str, ...],
) -> tuple[S, list[datetime], dict[str, np.ndarray], datetime]:
    """`_read_logged`を今の時刻で、別スレッドで回す。"""
    return await asyncio.to_thread(_read_logged, select, extract, variables, int(time.time()))


async def read_grid_points(latitudes: np.ndarray, longitudes: np.ndarray) -> MsmGridPointWeatherSeries:
    """地点ごとの最寄りの格子点の風・降水・気温の時系列（格子点の値のまま、現在時刻の正時から`domain/weather_elements.py: MSM_FORECAST_HOURS`時間ぶん）。読めなければ
    `MsmUnavailableError`。"""
    points, times, values, latest_run_end = await _read(
        lambda grid: grid.nearest_points(latitudes, longitudes), MsmGridPoints.values, tuple(FORECAST_VARIABLES),
    )
    return MsmGridPointWeatherSeries(times=times, points=points, latest_run_end=latest_run_end, **values)


async def forecast_times() -> ForecastTimes:
    """今の正時から読める予報の時刻（系列の時刻の形）と最新のrunの予報の終わり。読む時刻の並びは格子のどの点でも同じなので、
    格子の真ん中の1点で決める。読めなければ`MsmUnavailableError`。"""
    _, times, _, latest_run_end = await _read(
        lambda grid: grid.nearest_points(grid.latitude_of(np.array([grid.n_lat // 2])),
                                         grid.longitude_of(np.array([grid.n_lon // 2]))),
        MsmGridPoints.values, _WIND_VARIABLES,
    )
    return ForecastTimes(times=times, latest_run_end=latest_run_end)


def read_grid_block(south: float, west: float, north: float, east: float) -> MsmGridPointSeries:
    """矩形を覆う格子点（`domain/msm.py: MsmGrid.block_covering`）の全部の風と気温の時系列（格子点の値のまま、点の番号の順）。
    読めなければ`MsmUnavailableError`。ファイルを同期で読むので、イベントループの外で呼ぶ（どのスレッドで走らせるかは呼び手が決める）。"""
    points, times, values, latest_run_end = _read_logged(
        lambda grid: grid.block_covering(south, west, north, east).all_points(), MsmGridPoints.values,
        _WIND_AND_TEMPERATURE_VARIABLES, int(time.time()),
    )
    return MsmGridPointSeries(times=times, points=points, latest_run_end=latest_run_end, **values)


async def read_weather_grid(
    south: float, west: float, north: float, east: float, max_points: int,
) -> MsmWeatherGridSeries:
    """矩形のうち格子の範囲に入る部分の格子点を、点の数が`max_points`以下になるよう間引いた
    （`domain/msm.py: MsmBlock.thinned_points`）格子点ごとの風と降水の時系列（格子点の値のまま、点の番号の順）。
    読めなければ`MsmUnavailableError`。"""
    points, times, values, latest_run_end = await _read(
        lambda grid: grid.block_overlapping(south, west, north, east).thinned_points(max_points),
        MsmGridPoints.values,
        _WIND_AND_PRECIPITATION_VARIABLES,
    )
    return MsmWeatherGridSeries(times=times, points=points, latest_run_end=latest_run_end, **values)
