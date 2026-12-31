"""アメダスの観測値をRedisに置く・読む。

`AmedasObservation`の値で読み書きする。

観測値は観測所ごとの鍵にJSONで置き、全観測所を1往復で書く（`redis_json_cache`を通す）。鍵は型の形の署名を持つので、
型を変えたデプロイの直後に、前の形の値を読まない。
"""

import json

from app.domain.jma_amedas import AmedasObservation
from app.infrastructure.cache_identity import shape_digest
from app.infrastructure.jma_amedas_client import AMEDAS_REFRESH_INTERVAL_MINUTES
from app.infrastructure.redis_json_cache import get_bytes, set_many_bytes

_KEY_PREFIX = f"jma:amedas:{shape_digest(json.dumps(AmedasObservation.model_json_schema(), sort_keys=True))}"
#: 次のバッチが書き直すまで切らさない長さ。
_OBSERVATION_TTL_SECONDS = (AMEDAS_REFRESH_INTERVAL_MINUTES + 5) * 60
_OBSERVATION_CATEGORY = "cache:jma-amedas-redis"


def _observation_key(station_id: str) -> str:
    return f"{_KEY_PREFIX}:{station_id}"


class AmedasUnavailableError(Exception):
    """アメダスの観測値を出せない（観測所の観測値が無い）。口は503で理由を返す。"""


async def read_observation(station_id: str) -> AmedasObservation:
    """保存済みの観測値（バッチが書いたまま。地点で決まる欄はバッチが決めずNone）。観測値が無いときは投げる。"""
    observation = await get_bytes(
        _observation_key(station_id),
        decode=AmedasObservation.model_validate_json,
        category=_OBSERVATION_CATEGORY,
        station_id=station_id,
    )
    if observation is None:
        raise AmedasUnavailableError(f"観測所 {station_id} の観測値がありません。まだ取り込まれていないか、期限が切れました")
    return observation


async def write_observations(observations: dict[str, AmedasObservation]) -> None:
    """観測所ごと（観測所id → 観測値）に書き戻す。"""
    await set_many_bytes(
        {
            _observation_key(station_id): observation.model_dump_json().encode()
            for station_id, observation in observations.items()
        },
        ttl_seconds=_OBSERVATION_TTL_SECONDS,
        category=_OBSERVATION_CATEGORY,
    )
