"""起動で読み込むまで読めない、プロセス内の定義の全体。"""


class LoadedAtStartup[T]:
    """起動で読み込むまでは空の、プロセス内の定義の全体。"""

    def __init__(self, name: str) -> None:
        self._name = name
        self._value: T | None = None

    def current(self) -> T:
        """プロセス内の全体。読み込む前に読むのは起動の順の誤りなので、止める。"""
        if self._value is None:
            raise RuntimeError(f"{self._name}を読み込む前に読んだ（services/definitions_loading.py: refresh_definitions を先に通す）")
        return self._value

    def replace(self, value: T) -> None:
        """プロセス内の全体を差し替える。束縛を1回替えるだけなので、別スレッドの読みは前か後の全体のどちらかを見る。"""
        self._value = value
