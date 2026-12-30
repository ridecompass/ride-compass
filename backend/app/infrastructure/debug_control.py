"""debug_modeのランタイム切替。

切替は`.env`を書き換えない。プロセス再起動・再デプロイのたびに安全側
（`settings.debug_mode`の環境変数値、既定false）へ戻り、「戻し忘れ」が起きない。
"""

import logging

from app.config import settings


def set_debug_mode(enabled: bool) -> bool:
    """debug_modeをランタイムで切り替え、切り替え後の状態を返す。"""
    settings.debug_mode = enabled
    logging.getLogger().setLevel(logging.DEBUG if enabled else logging.INFO)
    return settings.debug_mode
