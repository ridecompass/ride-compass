"""解放した割り当ての領域を OS へ返す。

glibc の割り当ては、`free` した領域をプロセスに抱えたまま OS へ返さないことがあり、抱えた分もコンテナの
退避できないメモリ（anon）に数えられる。`malloc_trim(0)` は全アリーナの、ページ単位で丸ごと空いた領域を返す
（glibc 2.8 以降の `malloc_trim(3)`）。大きな割り当ては `mallopt(3)` の境目でヒープの外に置かせ、捨てたときに返させる。
glibc の無い環境（開発機の Windows・macOS）では何もしない。
"""

import ctypes
import logging
import sys
from collections.abc import Callable

from app.domain.stopwatch import elapsed_ms, start_timer

logger = logging.getLogger("ridecompass.heap")


def _libc_function(name: str, *argtypes: type) -> Callable[..., int] | None:
    """glibc の関数`name`。glibc でない libc（musl 等）は名前を持たないことがある。"""
    if not sys.platform.startswith("linux"):
        return None
    try:
        function = getattr(ctypes.CDLL(None), name, None)
    except OSError:
        return None
    if function is None:
        return None
    function.argtypes = list(argtypes)
    function.restype = ctypes.c_int
    return function


_malloc_trim = _libc_function("malloc_trim", ctypes.c_size_t)
_mallopt = _libc_function("mallopt", ctypes.c_int, ctypes.c_int)


def release_freed_heap() -> None:
    """解放した領域を OS へ返す。全アリーナの錠を順に取るので、イベントループの外（スレッド）から呼ぶ。"""
    if _malloc_trim is None:
        return
    started = start_timer()
    released = _malloc_trim(0)
    logger.info("malloc_trim released=%d ms=%d", released, elapsed_ms(started))


def return_large_buffers_at_once() -> None:
    """このプロセスの以後の、境目より大きい割り当てをヒープの外に置かせ、捨てたらすぐOSへ返させる。glibcは既定では、大きな割り当てを
    捨てるたびに境目を引き上げるので、数十MBの一時の配列がヒープに溜まって返されない。境目を明示して置くと、引き上げが止まる。"""
    if _mallopt is not None:
        _mallopt(-3, 128 * 1024)  # M_MMAP_THRESHOLDを、glibcの既定の初めの値に置く
