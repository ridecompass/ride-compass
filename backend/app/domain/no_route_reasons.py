"""ルート生成が候補を1本も返せないときの、利用者へ見せる理由の文。

道を選ぶ設定で結果が変わりうる理由は、変えてみる設定として、地図の道路のまとまり（`ROAD_OVERLAY_GROUP`）の名前を名指す。
"""

from app.domain.map_display import ROAD_OVERLAY_GROUP

_ROAD_SETTINGS_TAB = ROAD_OVERLAY_GROUP.label

#: 探索の範囲に入る道路が、1回の生成で扱える数を超えたとき。
SEARCH_AREA_TOO_LARGE_REASON = (
    "探索範囲の道路が多すぎるため、ルートを生成できませんでした。距離を短くするか、経由地・目的地を出発地に近づけてお試しください。"
)
#: 出発地を道路網へ寄せられなかったとき。
ORIGIN_OFF_ROAD_REASON = "出発地から走り出せる道が見つかりませんでした。出発地を道路沿いへ動かしてお試しください。"
#: 出発地の付近の道路データが無かったとき。
NO_ROAD_DATA_REASON = "出発地付近の道路データが未整備のため、候補を生成できませんでした。対応エリア外の可能性があります。"
#: ルート編集で送られたルートか、変えたルートが、つながっていないか、今の条件で通らない道を含むとき。
UNEDITABLE_REASON = (
    "編集したルートがつながっていないか、今の条件で通らない道を含むため評価できませんでした。描く所を変えるか、ルートの再生成をお試しください。"
)
#: ルート編集で描いた線の所を通る、今と違う道が無かったとき。
NO_OTHER_ROAD_REASON = "走りたい所を通る、現在と違う道がありません。描く所を変えてください。"
#: ルート編集で、周回の出発地をまたいで線を描いたとき。
DRAWN_ACROSS_ORIGIN_REASON = "出発地をまたいだ線では探せません。出発地の手前と先に分けて描いてください。"
#: 経由地・目的地を通る経路を結べなかったとき。
UNREACHABLE_POINTS_REASON = (
    f"指定した経由地・目的地を通る経路が見つかりませんでした。地点や「{_ROAD_SETTINGS_TAB}」の設定を変えてお試しください。"
)
#: 経由地を置かずに、目的地までの経路を結べなかったとき。
UNREACHABLE_DESTINATION_REASON = (
    f"指定した目的地までの経路が見つかりませんでした。地点や「{_ROAD_SETTINGS_TAB}」の設定を変えてお試しください。"
)


def no_route_of_length_reason(distance_km: float, closes_alone: bool) -> str:
    """長さの指定に合う経路が1本も無かったとき。`closes_alone`は経由地も目的地も置かない周回か。"""
    if closes_alone:
        return (
            f"出発地から回って全長{distance_km:.1f}km前後で戻れる経路が見つかりませんでした。"
            f"距離や「{_ROAD_SETTINGS_TAB}」の設定を変えてお試しください。"
        )
    return (
        f"置いた地点を通って全長{distance_km:.1f}km前後になる経路が見つかりませんでした。"
        f"距離や地点、「{_ROAD_SETTINGS_TAB}」の設定を変えてお試しください。"
    )
