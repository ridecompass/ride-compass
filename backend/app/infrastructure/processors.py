"""このプロセスが使える、計算機の芯の数。"""

import os
import sys


def usable_processors() -> int:
    if sys.platform == "win32":
        return os.cpu_count() or 1
    return len(os.sched_getaffinity(0))
