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
_NO_ROAD_DATA = "出発地付近の道路データが未整備のため、"
#: 探索して候補を作る生成で、出発地の付近の道路データが無かったとき。
NO_ROAD_DATA_REASON = f"{_NO_ROAD_DATA}候補を生成できませんでした。対応エリア外の可能性があります。"
#: 利用者が区間を差し替えて組んだ経路を評価し直すときに、出発地の付近の道路データが無かったとき。
NO_ROAD_DATA_FOR_SPLICED_REASON = f"{_NO_ROAD_DATA}ルートを組み立てられませんでした。"
#: 利用者が区間を差し替えて組んだ経路が、つながっていないか、今の条件で通らない道を含むとき。
UNSPLICEABLE_REASON = (
    "組み合わせた経路がつながっていないか、今の条件で通らない道を含むため評価できませんでした。区間の選び直しか、ルートの再生成をお試しください。"
)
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
