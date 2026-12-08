"""費用の軸の公開読み取りAPI。

画面（設定の軸ごとの倍率・結果の代償の内訳・地図のレンズと凡例）が、軸の名前・説明・アイコン・レンズの段と、軸の帳簿（体力か
道のストレスか）を読む。プロセス内の定義（`domain/model_settings.py: current_model_settings`）から返すので、管理APIで書いた定義は
再デプロイなしにここへ出る。
"""

import asyncio

from fastapi import APIRouter, Depends

from app.domain.axis_catalog import CostAxisCatalogResponse, cost_axis_catalog_response
from app.domain.model_settings import ModelSettings, current_model_settings

router = APIRouter()


@router.get("/api/cost-axes", response_model=CostAxisCatalogResponse)
async def get_cost_axis_catalog(settings: ModelSettings = Depends(current_model_settings)) -> CostAxisCatalogResponse:
    return await asyncio.to_thread(cost_axis_catalog_response, settings)
