"""本番のbackendと本番の実データで、ルートを作れるかと、作ったルートを編集できるかを見る
（`.github/workflows/deploy-backend.yml`がデプロイのあとに、`.github/workflows/prod-route-check.yml`が1日1回呼ぶ）。

    python backend/scripts/prod_route_check.py

利用者の画面と同じAPIを外から通す: 画面の既定の条件で生成を1回 → 終わるまで結果を聞く → 1本目の候補を逆回りに
する編集を1回 → 終わるまで結果を聞く。候補が0件か、逆回りのルートが返らなければ、理由を出して終了コード1で終わる。応答の中身
（区間の値・内訳）はコードだけで決まるので CI のテストが見て、ここでは見ない。本番には書き込まない（生成の結果はbackendのメモリに置かれ、期限が来ると消える）。
何を見るか・上限の根拠は docs/architecture/tech-stack.md「本番でルートを作る確かめ」。
"""

from __future__ import annotations

import json
import sys
import time
import urllib.request
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.domain.map_marks import MAX_RIDE_BAND_POINTS
from app.domain.route_request import ASSUMED_SPEED_KMH, DEFAULT_MAX_ROUTES
from app.domain.time_zone import JST

#: 起点（緯度, 経度）。取込範囲の中の決まった地点で、毎回同じ所を作る。
START_POINT = (35.7597, 139.7387)
DISTANCE_KM = 15.0
#: 逆回りで、元のルートに沿って引く走りたい所の幅（m）。
BAND_WIDTH_M = 300
#: 最初の生成を頼んでから、編集の結果が出るまで待つ上限（秒）。超えたら失敗にする。
GENERATION_LIMIT_SECONDS = 120
POLL_INTERVAL_SECONDS = 1.0
#: 1回の要求の上限（秒）。backendが応答しないまま止まったときに、待ちの上限を越えて待たない。
REQUEST_TIMEOUT_SECONDS = 30


def generation_request(now: datetime) -> dict:
    """画面の既定の条件（候補数・巡航速度）の生成の要求。既定はbackendの宣言が持ち、画面へは生成物で
    配られる。重み・道の避け方・許容幅は送らず、backendの既定で作らせる。"""
    return {
        "latitude": START_POINT[0],
        "longitude": START_POINT[1],
        "distance_km": DISTANCE_KM,
        "road_avoidance": {},
        "max_routes": DEFAULT_MAX_ROUTES,
        "assumed_speed_kmh": ASSUMED_SPEED_KMH,
        "start_time": now.astimezone(JST).isoformat(timespec="seconds"),
    }


def edit_request(now: datetime, edge_ids: list[str], line: list[list[float]]) -> dict:
    """ルート（区間の列`edge_ids`・線`line`の[経度, 緯度]）を逆回りにする要求。"""
    step = -(-len(line) // MAX_RIDE_BAND_POINTS)
    path = [{"latitude": latitude, "longitude": longitude} for longitude, latitude, *_ in line[::-step]]
    band = {"kind": "ride_band", "path": path, "width_m": BAND_WIDTH_M}
    return {
        **generation_request(now),
        "edit": {"edge_ids": edge_ids, "base_edge_ids": edge_ids, "change": {"kind": "reverse", "band": band}},
    }


def problems(result: dict, subject: str) -> list[str]:
    """生成の結果のうち、利用者に見える壊れ（`subject`が返らない）。"""
    if result["routes"]:
        return []
    return [f"{subject}が返らない（理由: {result.get('no_candidates_reason')}）"]


def _request(method: str, url: str, body: dict | None = None) -> dict:
    data = None if body is None else json.dumps(body).encode("utf-8")
    request = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT_SECONDS) as response:
        return json.load(response)


def generate(origin: str, body: dict, deadline: float) -> dict:
    """生成を頼み、終わるまで結果を聞く。失敗・締め切り（`time.monotonic`の値）超えは例外にする。"""
    started = time.monotonic()
    job = _request("POST", f"{origin}/api/routes/generate", body)
    polls = 0
    while True:
        if time.monotonic() > deadline:
            raise RuntimeError(f"生成と編集が{GENERATION_LIMIT_SECONDS}秒で終わらない（この要求の結果を聞いた回数 {polls}）")
        time.sleep(POLL_INTERVAL_SECONDS)
        state = _request("GET", f"{origin}/api/routes/generate/{job['job_id']}")
        polls += 1
        if state["status"] == "done":
            print(f"生成 {time.monotonic() - started:.1f}秒（結果を聞いた回数 {polls}）")
            return state["result"]
        if state["status"] == "failed":
            raise RuntimeError(f"生成が失敗した: {state['error']}")


def main() -> int:
    from _production_origins import production_origin

    backend = production_origin("backend")
    now = datetime.now(JST)
    deadline = time.monotonic() + GENERATION_LIMIT_SECONDS
    try:
        result = generate(backend, generation_request(now), deadline)
        found = problems(result, "候補")
        for route in result["routes"][:1]:
            request = edit_request(now, route["edge_ids"], route["geometry"]["coordinates"])
            found += problems(generate(backend, request, deadline), "逆回りのルート")
    except RuntimeError as error:
        found = [str(error)]
    for line in found:
        print(f"失敗: {line}")
    if found:
        return 1
    print(f"通った: 候補 {len(result['routes'])} 件で、逆回りのルートも返る")
    return 0


if __name__ == "__main__":
    sys.exit(main())
