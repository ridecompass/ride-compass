"""`infrastructure/simple_api_client.py`——「キャッシュ参照→fetch→エラー処理→
キャッシュ書き戻し」の骨格。

ここで見ないもの:
- 上流ごとのURL・要求パラメータ・応答の読み方 → 各クライアントのテスト
  （`test_jma_warning_client.py`・`test_wbgt_client.py`）
- ログの出力先・`/api/debug/stats`の集計・失敗の記録の中身（例外の種類と文言） → `debug_log`側
  （`test_debug_log.py`）。ここでは**`fields`へ何を書くか**（キャッシュの当たり外れと、成功か失敗か）
  だけを見るため、`log_external_call`を差し替えて受け取る
"""

import pytest
from cachetools import TTLCache

from app.infrastructure import simple_api_client
from tests.fake_external_log import record_external_calls


def _counting_fetch(value):
    """呼ばれた回数を数えるfetch。キャッシュが効いたかは呼び出し回数でしか分からない。"""
    calls: list[int] = []

    async def fetch():
        calls.append(1)
        return value

    return fetch, calls


@pytest.mark.parametrize("value", ["v", None])
async def test_the_first_call_fetches_and_the_next_one_is_answered_from_the_cache(monkeypatch, value):
    """該当なし（None）も同じに残す。未取得と取り違えると、該当なしの地点のたびに上流を叩き、上流の回数の約束に当たる。"""
    recorded = record_external_calls(monkeypatch, simple_api_client)
    cache: TTLCache = TTLCache(maxsize=4, ttl=60)
    fetch, calls = _counting_fetch(value)

    assert await simple_api_client.cached_fetch("cat", fetch, cache=cache, key="k") == value
    assert await simple_api_client.cached_fetch("cat", fetch, cache=cache, key="k") == value

    assert len(calls) == 1
    assert [call.fields["cache"] for call in recorded] == ["miss", "hit"]
    assert recorded[0].fields["result"] == "ok"


async def test_a_reading_that_trips_on_the_shape_fails_as_a_shape_error(monkeypatch):
    """読み方が項目の欠け・型の違いでつまずいたら、配信の形の誤りとして投げる（口はそれを502にする）。"""
    recorded = record_external_calls(monkeypatch, simple_api_client)
    cache: TTLCache = TTLCache(maxsize=4, ttl=60)

    async def fetch():
        raise ValueError("bad json")

    with pytest.raises(simple_api_client.UnexpectedShapeError, match=r"cat: ValueError\('bad json'\)"):
        await simple_api_client.cached_fetch("cat", fetch, cache=cache, key="k")

    assert [call.fields["error_type"] for call in recorded] == ["UnexpectedShapeError"]
    assert "k" not in cache
