"""重い読み込みを済ませた「ひな形」のプロセスを1つ置き、頼まれるたびにそこから1つずつ枝分かれ（fork）させる。

枝は、ひな形が読み込んだものを写さずに読み、終わればメモリを丸ごとOSへ返す。アプリのプロセスからじかに枝分かれさせないのは、
スレッドが走っている間に枝分かれすると、ほかのスレッドが取っていた錠が枝の中で外れないままになるため。ひな形はスレッドを持たない。

アプリと枝は、枝ごとの1本のソケットで、長さを前に付けたpickleの塊をやり取りする（どちらも同じアプリのコードで、外から届く塊は読まない）。
枝は、アプリの側がソケットの書く側を閉じたら終わる。Linuxだけで動く（Windowsに枝分かれは無い）。
"""

import asyncio
import copyreg
import io
import logging
import os
import pickle
import signal
import socket
import struct
import subprocess
import sys
import threading
import traceback
from collections.abc import Callable, Mapping
from types import MappingProxyType
from typing import Any

logger = logging.getLogger("ridecompass.process_template")

_LENGTH = struct.Struct("!Q")


def _read_only(values: dict[Any, Any]) -> Mapping[Any, Any]:
    # `MappingProxyType`は名前で引けない型なので、塊の中で名指せる関数で包む。
    return MappingProxyType(values)


class _Pickler(pickle.Pickler):
    """読むだけの辞書も運び、`shared`（idから名前）の値は中身を運ばずに名前だけを書く。"""

    dispatch_table = {**copyreg.dispatch_table, MappingProxyType: lambda proxy: (_read_only, (dict(proxy),))}

    def __init__(self, file: io.BytesIO, shared: Mapping[int, str]) -> None:
        super().__init__(file)
        self._shared = shared

    def persistent_id(self, obj: object) -> str | None:
        return self._shared.get(id(obj))


class _Unpickler(pickle.Unpickler):
    def __init__(self, file: io.BytesIO, shared: Mapping[str, object]) -> None:
        super().__init__(file)
        self._shared = shared

    def persistent_load(self, pid: str) -> object:
        return self._shared[pid]


def packed(value: object, shared: Mapping[str, object] = MappingProxyType({})) -> bytes:
    """`value`を長さを前に付けた塊にする。`shared`は、受け取る側が同じ名前で持つ値。"""
    file = io.BytesIO()
    _Pickler(file, {id(held): name for name, held in shared.items()}).dump(value)
    body = file.getvalue()
    return _LENGTH.pack(len(body)) + body


def unpacked(body: bytes, shared: Mapping[str, object] = MappingProxyType({})) -> Any:
    return _Unpickler(io.BytesIO(body), shared).load()


async def read_message(reader: asyncio.StreamReader) -> Any:
    """次の塊。相手が閉じていればNone。"""
    try:
        (length,) = _LENGTH.unpack(await reader.readexactly(_LENGTH.size))
        return unpacked(await reader.readexactly(length))
    except (asyncio.IncompleteReadError, ConnectionError):
        return None


def receive(sock: socket.socket, shared: Mapping[str, object] = MappingProxyType({})) -> Any:
    """次の塊を、届くまで待って読む（ひな形と枝の側）。相手が閉じていればNone。"""
    head = _received(sock, _LENGTH.size)
    body = None if head is None else _received(sock, _LENGTH.unpack(head)[0])
    return None if body is None else unpacked(body, shared)


def _received(sock: socket.socket, size: int) -> bytes | None:
    parts = bytearray()
    while len(parts) < size:
        try:
            part = sock.recv(min(size - len(parts), 1 << 20))
        except ConnectionError:
            # 相手が、こちらの送った塊を読み残して閉じた。
            return None
        if not part:
            return None
        parts += part
    return bytes(parts)


class ProcessTemplate:
    """枝分かれの元のプロセス。`entry`（`モジュール:関数`）を新しいPythonで呼び、`setup`を渡して、読み込み終わるまで待つ（スレッドから作る）。"""

    def __init__(self, entry: str, setup: object) -> None:
        module, function = entry.split(":")
        self._control, theirs = socket.socketpair()
        with theirs:
            self._process = subprocess.Popen(
                [sys.executable, "-c", f"from {module} import {function}; {function}({theirs.fileno()})"],
                pass_fds=(theirs.fileno(),),
                # 行列の計算の部品がスレッドを持つと、枝分かれの時にスレッドが走っていることになる。
                env={**os.environ, "PYTHONPATH": os.pathsep.join(filter(None, sys.path)), "OPENBLAS_NUM_THREADS": "1"},
            )
        self._control.sendall(packed(setup))
        if receive(self._control) is None:
            self.retire()
            raise RuntimeError("枝分かれの元のプロセスが、読み込みの途中で終わりました")

    @property
    def alive(self) -> bool:
        return self._process.poll() is None

    async def fork(self) -> tuple[asyncio.StreamReader, asyncio.StreamWriter]:
        """枝を1つ起こし、それとやり取りする口を返す。"""
        ours, theirs = socket.socketpair()
        with theirs:
            try:
                socket.send_fds(self._control, [b"\0"], [theirs.fileno()])
            except OSError:
                ours.close()
                raise
        return await asyncio.open_unix_connection(sock=ours)

    def retire(self) -> None:
        """もう枝分かれさせない。走っている枝は最後まで走り、全部終わってからひな形も終わる。"""
        self._control.close()
        threading.Thread(target=self._process.wait, daemon=True).start()


def serve_forks(control: socket.socket, branch: Callable[[socket.socket], None]) -> None:
    """ひな形の側: 読み込み終えたことを伝え、頼まれるたびに枝分かれして`branch`を呼ぶ。頼む側が閉じたら、枝が全部終わるのを待って返る。"""
    # 終わった枝をカーネルに片付けさせる。
    signal.signal(signal.SIGCHLD, signal.SIG_IGN)
    control.sendall(packed("ready"))
    while True:
        asked, handles, _, _ = socket.recv_fds(control, 1, 1)
        if not asked:
            break
        with socket.socket(fileno=handles[0]) as sock:
            try:
                child = os.fork()
            except OSError:
                # 頼んだ側には、枝が答えずに閉じたと見える。次の頼みは受ける。
                continue
            if child == 0:
                try:
                    control.close()
                    signal.signal(signal.SIGCHLD, signal.SIG_DFL)
                    branch(sock)
                except BaseException as exc:  # noqa: BLE001 枝はここで終わり、投げ直しても受け手がいない。原因はこの行にしか残らない。
                    logger.error("枝が答えずに終わります error=%s\n%s", type(exc).__name__,
                                 "".join(traceback.format_tb(exc.__traceback__)).rstrip())
                finally:
                    # ひな形の続き（次の頼みを待つ・後片付け）へ戻らない。
                    os._exit(0)
    try:
        # SIGCHLDを無視している間は、枝が全部終わるまで待って、枝が無いと返る。
        os.wait()
    except ChildProcessError:
        return
