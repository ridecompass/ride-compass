"""ルート生成を1件ずつ別のプロセスで動かし、1件が使えるメモリに上限を付ける。

使い切った生成だけが終わり、アプリのプロセス（地図の配信・ほかの生成）は続く。生成のプロセスは、道路網と、取込範囲全体を数えた値を
読み込み済みのひな形（`infrastructure/process_template.py`）から枝分かれさせるので、1件ごとに読み直さない。枝が読むものはどれも、ひな形が
古ければ枝の中で求め直す作りのまま（`network_classes`等）で、ひな形の新しさは速さだけを決める。

ジョブの記録・枠・メモリの元締めはアプリのプロセスが持つ。切り上げの合図・見せられる本数・メモリの取り置きは、枝とのソケットで運ぶ。
"""

import asyncio
import contextlib
import gc
import importlib
import logging
import os
import pickle
import queue
import socket
import threading
import traceback
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, Protocol

from asgi_correlation_id import correlation_id

from app.domain.errors import GenerationMemoryError, SearchAreaTooLargeError, SearchMemoryBusyError
from app.domain.model_settings import ModelSettings, current_model_settings
from app.domain.region import bbox_covering_points
from app.domain.road_network import RoadNetwork
from app.domain.route_kernels import compile_route_kernels
from app.infrastructure import road_network_store
from app.infrastructure.container_memory import end_first_when_short, limit_own_memory, memory_note
from app.infrastructure.debug_log import error_type_label
from app.infrastructure.msm_client import MsmUnavailableError
from app.infrastructure.process_template import ProcessTemplate, packed, read_message, receive, serve_forks
from app.infrastructure.request_log import configure_logging
from app.services.generation_slots import SEARCH_CUT, SEARCH_SEQUEL, SearchCut, SearchLeft, SearchSequel
from app.services.graph_service import SEARCH_MEMORY, SearchMemory, generation_memory_bytes, network_burden_fills
from app.services.weather_service import WeatherService

logger = logging.getLogger("ridecompass.generation_process")

#: 塊の中で、中身を運ばずに名前だけで渡す道の区分の名前。同じ実体で渡さないと、枝が取込範囲全体の区分の列を作り直す（`network_classes`）。
_ROAD_CLASSES = "road_classes"


class GenerationRunner(Protocol):
    """生成の呼び出し1つを走らせて結果を返す。結果も例外も、じかに呼んだ時と同じ。"""

    async def __call__[T](self, call: Callable[[], Awaitable[T]]) -> T: ...


async def run_here[T](call: Callable[[], Awaitable[T]]) -> T:
    """アプリのプロセスの中で走らせる（枝分かれの無い開発機と、テスト）。"""
    return await call()


@dataclass(frozen=True)
class _Setup:
    settings: ModelSettings
    debug: bool
    #: 生成の呼び出しが名指すモジュール。枝ごとに読み込まずに済むよう、ひな形が読み込んでおく。
    modules: tuple[str, ...]


@dataclass(frozen=True)
class _Task:
    call: Callable[[], Awaitable[Any]]
    memory_bytes: int | None
    resume: SearchLeft | None
    request_id: str | None


# アプリから枝へ。
@dataclass(frozen=True)
class _CutNow:
    pass


@dataclass(frozen=True)
class _Granted:
    reserved: int


@dataclass(frozen=True)
class _Refused:
    #: 断る例外の種類と、2つ目の引数（収まる区間の数）。
    error: type[SearchAreaTooLargeError] | type[SearchMemoryBusyError]
    fits: int


# 枝からアプリへ。
@dataclass(frozen=True)
class _Listening:
    listening: bool


@dataclass(frozen=True)
class _Showable:
    count: int


@dataclass(frozen=True)
class _Reserve:
    edges: int


@dataclass(frozen=True)
class _Release:
    reserved: int


@dataclass(frozen=True)
class _Done:
    value: Any
    left: SearchLeft | None


@dataclass(frozen=True)
class _Failed:
    #: 例外の種類・`args`・属性。例外のまま運ぶと、`args`と違う引数で作る種類を受け取る側で組み直せない。
    error: tuple[type[Exception], tuple[Any, ...], dict[str, Any]]
    #: 枝の中の呼び出しの段。
    trace: str


class GenerationProcesses:
    """アプリの側: ひな形を1つ持ち、呼び出しごとに枝を起こして結果を待つ（`GenerationRunner`）。"""

    def __init__(self, memory: SearchMemory, *, debug: bool, modules: tuple[str, ...]) -> None:
        self._memory = memory
        self._debug = debug
        self._modules = modules
        self._template: ProcessTemplate | None = None
        self._warmed: tuple[RoadNetwork, ModelSettings] | None = None
        self._lock = asyncio.Lock()

    async def refresh(self) -> None:
        """ひな形が無い・終わっている・道路網か設定が入れ替わっていれば、作り直す。作る間も、前のひな形から枝分かれできる。"""
        async with self._lock:
            network, settings = await asyncio.to_thread(road_network_store.current), current_model_settings()
            if self._warmed is not None and self._alive() is not None and (
                    self._warmed[0] is network and self._warmed[1].road_classes is settings.road_classes and self._warmed[1] == settings):
                return
            fresh = await asyncio.to_thread(
                ProcessTemplate, f"{__name__}:{serve_generations.__name__}", _Setup(settings, self._debug, self._modules))
            self.close()
            self._template, self._warmed = fresh, (network, settings)

    def close(self) -> None:
        """もう枝を起こさない。走っている枝は最後まで走る。"""
        if self._template is not None:
            self._template.retire()
            self._template = None

    def _alive(self) -> ProcessTemplate | None:
        return self._template if self._template is not None and self._template.alive else None

    async def _fork(self) -> tuple[asyncio.StreamReader, asyncio.StreamWriter, dict[str, object]]:
        """枝とやり取りする口と、ひな形が持つ値。ひな形が終わっていれば作り直す。"""
        for _ in range(2):
            if self._alive() is None:
                await self.refresh()
            template, warmed = self._alive(), self._warmed
            if template is None or warmed is None:
                break
            try:
                reader, writer = await template.fork()
            except OSError as exc:
                # ひな形が、確かめた直後に終わった。
                logger.warning("生成のひな形から枝分かれできません error=%s", error_type_label(exc))
                if self._template is template:
                    self.close()
            else:
                return reader, writer, {_ROAD_CLASSES: warmed[1].road_classes}
        raise RuntimeError("生成のプロセスを起こせない")

    async def __call__[T](self, call: Callable[[], Awaitable[T]]) -> T:
        cut, sequel = SEARCH_CUT.get(SearchCut()), SEARCH_SEQUEL.get(None)
        reserved = 0
        reader, writer, shared = await self._fork()
        try:
            task = _Task(call, generation_memory_bytes(), None if sequel is None else sequel.resume, correlation_id.get())
            writer.write(packed(task, shared))
            with cut.relayed(lambda: writer.write(packed(_CutNow()))):
                while (message := await read_message(reader)) is not None:
                    match message:
                        case _Listening(listening):
                            cut.listen(listening)
                        case _Showable(count):
                            cut.showable(count)
                        case _Reserve(edges):
                            try:
                                granted = await self._memory.reserve(edges)
                            except SearchAreaTooLargeError as exc:
                                writer.write(packed(_Refused(SearchAreaTooLargeError, exc.limit)))
                            except SearchMemoryBusyError as exc:
                                writer.write(packed(_Refused(SearchMemoryBusyError, exc.available)))
                            else:
                                reserved += granted
                                writer.write(packed(_Granted(granted)))
                        case _Release(returned):
                            self._memory.release(returned)
                            reserved -= returned
                        case _Done(value, left):
                            if sequel is not None:
                                sequel.left = left
                            return value
                        case _Failed(carried, trace):
                            error = _rebuilt(*carried)
                            logger.info("生成のプロセスの中で投げた例外 error=%s\n%s", error_type_label(error), trace.rstrip())
                            raise error
            logger.warning("生成のプロセスが、答えずに終わりました（メモリが尽きてカーネルが止めたか、異常終了）")
            raise GenerationMemoryError
        finally:
            # 枝のメモリがOSへ返ってから、取り置きと枠を返す。
            await _ended(reader, writer)
            self._memory.release(reserved)


async def _ended(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    """枝を終わらせ、終わるまで待つ（待つ間に取り消されても、待ち続ける）。"""
    with contextlib.suppress(OSError):
        writer.write_eof()
    closing = asyncio.ensure_future(reader.read())
    while not closing.done():
        with contextlib.suppress(asyncio.CancelledError):
            await asyncio.wait([closing])
    # 枝が先に閉じた時の誤りは、終わったことに変わりがない。
    closing.exception()
    writer.close()


def serve_generations(handle: int) -> None:
    """ひな形の側の入口（`ProcessTemplate`が新しいPythonで呼ぶ）。"""
    control = socket.socket(fileno=handle)
    setup: _Setup = receive(control)
    configure_logging(setup.debug)
    for module in setup.modules:
        importlib.import_module(module)
    compile_route_kernels()
    _warm(setup.settings)
    # 枝がごみ集めで長生きのオブジェクトに触ると、触ったページが枝ごとに写される。
    gc.collect()
    gc.freeze()
    logger.info("生成のひな形を読み込みました %s", memory_note())
    serve_forks(control, lambda sock: _generate(sock, setup.settings))


def _warm(settings: ModelSettings) -> None:
    """取込範囲全体を数える値を求めておく。"""
    network = road_network_store.current()
    network_burden_fills(network, settings)
    middle = network.middle()
    try:
        series = WeatherService().get_weather_forecast_lattice(bbox_covering_points([middle], 1.0))
    except MsmUnavailableError as exc:
        # 入れたばかりの本番は、予報を同期し終えていない。倍率は枝が求める。
        logger.info("予報を読めないため、風の倍率は生成の中で求めます %s", exc)
    else:
        network.wind_height_factors(series.lattice.grid, settings.tuning)


class _AskedMemory:
    """枝の側: メモリの取り置きを、アプリのプロセスの元締めへ頼む（`MemoryShares`）。"""

    def __init__(self, send: Callable[[object], None], replies: "queue.SimpleQueue[_Granted | _Refused]") -> None:
        self._send = send
        self._replies = replies

    async def reserve(self, edges: int) -> int:
        self._send(_Reserve(edges))
        reply = await asyncio.to_thread(self._replies.get)
        if isinstance(reply, _Refused):
            raise reply.error(edges, reply.fits)
        return reply.reserved

    def release(self, reserved: int) -> None:
        self._send(_Release(reserved))


def _generate(sock: socket.socket, settings: ModelSettings) -> None:
    """枝の本体: 頼まれた呼び出しを1つ走らせ、結果か例外を送る。"""
    end_first_when_short()
    task: _Task | None = receive(sock, {_ROAD_CLASSES: settings.road_classes})
    if task is None:
        return
    if task.memory_bytes is not None:
        limit_own_memory(task.memory_bytes)
    correlation_id.set(task.request_id)
    sending = threading.Lock()

    def send(message: object) -> None:
        # 探しているスレッドからも送る。
        body = packed(message)
        with sending:
            sock.sendall(body)

    answer = asyncio.run(_answer(sock, task, send))
    logger.info("生成のプロセスを終えます %s", memory_note())
    sock.sendall(answer)


async def _answer(sock: socket.socket, task: _Task, send: Callable[[object], None]) -> bytes:
    """呼び出しの結果か例外の塊。"""
    cut = SearchCut(lambda count: send(_Showable(count)), lambda listening: send(_Listening(listening)))
    sequel = SearchSequel(task.resume, task.resume)
    replies: queue.SimpleQueue[_Granted | _Refused] = queue.SimpleQueue()
    SEARCH_CUT.set(cut)
    SEARCH_SEQUEL.set(sequel)
    SEARCH_MEMORY.set(_AskedMemory(send, replies))
    threading.Thread(target=_listen, args=(sock, cut, replies), daemon=True).start()
    try:
        return packed(_Done(await task.call(), sequel.left))
    # 例外は何であれアプリの側へ渡し、そこで投げ直す（握りつぶさない）。
    except Exception as exc:  # noqa: BLE001
        trace = "".join(traceback.format_tb(exc.__traceback__))
        return packed(_Failed(_portable(GenerationMemoryError() if isinstance(exc, MemoryError) else exc), trace))


def _portable(exc: Exception) -> tuple[type[Exception], tuple[Any, ...], dict[str, Any]]:
    """例外を、プロセスをまたいで運べる形（`_Failed.error`）にする。運べない値を持っていれば、種類の名前だけを持つ例外に替える。"""
    parts = type(exc), exc.args, vars(exc)
    try:
        return pickle.loads(pickle.dumps(parts))
    except (TypeError, AttributeError, pickle.PickleError):
        return RuntimeError, (error_type_label(exc),), {}


def _rebuilt(kind: type[Exception], args: tuple[Any, ...], state: dict[str, Any]) -> Exception:
    error = kind.__new__(kind, *args)
    vars(error).update(state)
    return error


def _listen(sock: socket.socket, cut: SearchCut, replies: "queue.SimpleQueue[_Granted | _Refused]") -> None:
    """アプリからの言葉を聞き続ける。アプリが閉じたら（やめた・アプリが終わった）、計算の途中でも枝ごと終わる。"""
    while (message := receive(sock)) is not None:
        if isinstance(message, _CutNow):
            cut.ask()
        else:
            replies.put(message)
    os._exit(0)
