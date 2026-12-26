"""debug_modeのランタイム切替の管理API（HTTP Basic認証で保護する）。"""

from fastapi import APIRouter, Depends

from app.api.admin_auth import require_admin_basic_auth
from app.config import settings
from app.infrastructure.debug_control import set_debug_mode
from app.domain.strict_model import StrictModel

router = APIRouter(prefix="/api/admin/debug", tags=["debug-admin"], dependencies=[Depends(require_admin_basic_auth)])


class DebugModeRequest(StrictModel):
    enabled: bool


class DebugModeResponse(StrictModel):
    debug_mode: bool


@router.post("/mode")
def update_debug_mode(payload: DebugModeRequest) -> DebugModeResponse:
    """debug_modeをランタイムで切り替える（`.env`は書き換えない、プロセス再起動不要）。

    再起動・再デプロイのたびに環境変数の値へ戻る（戻し忘れが残らない）。
    """
    return DebugModeResponse(debug_mode=set_debug_mode(payload.enabled))


@router.get("/mode")
def read_debug_mode() -> DebugModeResponse:
    return DebugModeResponse(debug_mode=settings.debug_mode)
