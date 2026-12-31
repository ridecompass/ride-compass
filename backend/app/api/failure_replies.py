"""想定した失敗（上流から取れない・DBに届かない等）を、利用者へ返す状態と文にする。どの失敗をどの状態にするかは1つの表が持ち、`failure_reply`も例外の扱いの登録もそこから引く。

失敗は途中の層で値に替えずに投げ、口では捕まえずに、ここがアプリ単位の例外の扱いで返す（口ごとに書くと、書き忘れた口だけが
500になる）。ルート生成のジョブの失敗の文も同じ`failure_reply`で決める。決め方に無い例外（実装の誤り等）は500のまま表へ出す。
上流の失敗の文には種類だけを載せる（例外の文はURLの問い合わせに座標が乗りうる）。DBの失敗の文には例外の文を載せない（接続先や
SQLが混じる）。上流の失敗の中身は記録（`log_external_call`）に残り、DBの失敗の中身はここがWARNINGで残す。
"""

import json
import logging
from collections.abc import Callable

import httpx
from fastapi import FastAPI, Request, status
from google.auth.exceptions import TransportError as GoogleTransportError
from fastapi.responses import JSONResponse
from sqlalchemy.exc import DBAPIError
from sqlalchemy.exc import TimeoutError as PoolTimeoutError

from app.domain.errors import GenerationMemoryError, SequelExpiredError, WriteRejectedError
from app.domain.no_route_reasons import SEARCH_AREA_TOO_LARGE_REASON
from app.domain.time_frames import StaleTimeFrameError
from app.domain.tuning import TuningValueError
from app.infrastructure.database import DB_UNAVAILABLE_ERRORS
from app.infrastructure.debug_log import error_type_label
from app.infrastructure.jma_amedas_store import AmedasUnavailableError
from app.infrastructure.msm_client import MsmUnavailableError
from app.infrastructure.simple_api_client import UnexpectedShapeError

#: 上流が返した本文がJSONでないとき（`httpx.Response.json`）も、上流の障害として数える。Google の証明書を取れないとき（ログインの確かめ）も上流の障害。
UPSTREAM_ERRORS: tuple[type[Exception], ...] = (httpx.HTTPError, json.JSONDecodeError, UnexpectedShapeError, GoogleTransportError)

logger = logging.getLogger("ridecompass.failure_replies")


def _db_failure_reply(exc: Exception) -> tuple[int, str]:
    """原因は種類・ドライバの例外の種類・SQLSTATEで残す。例外の文は、接続とプールの段の失敗（問い合わせを持たない）だけ1行目を
    載せる。ほかの文はSQLと引数・ORMの対象（座標・OSMのidが乗りうる）を含みうる。"""
    orig = exc.orig if isinstance(exc, DBAPIError) else None
    connecting = isinstance(exc, (OSError, PoolTimeoutError)) or (isinstance(exc, DBAPIError) and exc.statement is None)
    logger.warning(
        "DBへのアクセスに失敗しました error=%s driver_error=%s sqlstate=%s detail=%s",
        error_type_label(exc),
        # asyncpgの方言は、ドライバの例外を汎用の例外で包み、元を`__cause__`に持つ。
        None if orig is None else error_type_label(orig.__cause__ or orig),
        getattr(orig, "sqlstate", None),
        next(iter(str(exc).splitlines()), None) if connecting else None,
    )
    return (status.HTTP_503_SERVICE_UNAVAILABLE,
            "DBへのアクセスに失敗しました。DB接続と、テーブルが作られているかを確認してください。")


#: 想定した失敗の種類→利用者へ返す状態と文。上から順に当て、最初に当たった行で返す。アプリの例外の扱いの登録もここから引く。
_REPLIES: tuple[tuple[tuple[type[Exception], ...], Callable[[Exception], tuple[int, str]]], ...] = (
    (UPSTREAM_ERRORS,
     lambda exc: (status.HTTP_502_BAD_GATEWAY, f"外部の配信元から取得できませんでした（{error_type_label(exc)}）")),
    ((MsmUnavailableError,), lambda exc: (status.HTTP_503_SERVICE_UNAVAILABLE, f"気象の数値予報を読めません（{exc}）")),
    ((AmedasUnavailableError, TuningValueError), lambda exc: (status.HTTP_503_SERVICE_UNAVAILABLE, str(exc))),
    # 画面はコマの一覧を読み直してから求め直す。
    ((StaleTimeFrameError,), lambda exc: (status.HTTP_409_CONFLICT, "選んだ時刻の情報が古くなりました")),
    ((GenerationMemoryError,), lambda exc: (status.HTTP_503_SERVICE_UNAVAILABLE, SEARCH_AREA_TOO_LARGE_REASON)),
    ((SequelExpiredError,), lambda exc: (status.HTTP_410_GONE, str(exc))),
    ((WriteRejectedError,), lambda exc: (status.HTTP_409_CONFLICT, str(exc))),
    (DB_UNAVAILABLE_ERRORS, _db_failure_reply),
)


def failure_reply(exc: BaseException) -> tuple[int, str] | None:
    """想定した失敗なら、利用者へ返す状態と文。決め方に無い例外ならNone。"""
    for error_types, reply in _REPLIES:
        if isinstance(exc, error_types):
            return reply(exc)
    return None


async def _reply(request: Request, exc: Exception) -> JSONResponse:
    del request
    reply = failure_reply(exc)
    if reply is None:
        raise exc
    status_code, detail = reply
    return JSONResponse(status_code=status_code, content={"detail": detail})


def install_failure_replies(app: FastAPI) -> None:
    for error_types, _ in _REPLIES:
        for error_type in error_types:
            app.add_exception_handler(error_type, _reply)
