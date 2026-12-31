"""ルート生成が候補を1本も返せないときの理由と、条件のとおりには出せなかったときの知らせの、利用者へ見せる文。

道を選ぶ設定で結果が変わりうる理由は、変えてみる設定として、地図の道路のまとまり（`ROAD_OVERLAY_GROUP`）の名前を名指す。
"""

from enum import Enum

from app.domain.errors import GENERATION_BUSY_MESSAGE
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
    "編集したルートがつながっていないか、今の条件で通らない道を含むため評価できませんでした。変える所を選び直すか、ルートの再生成をお試しください。"
)
#: 前に走ったルートを出し直すとき、今の道路データに無い道か、今の条件で通らない道を含むとき。
UNRIDABLE_AGAIN_REASON = "前に走ったルートに、なくなった道か、今の条件で通らない道が含まれるため、表示できませんでした。"
#: ルート編集で、選んだ範囲に今と違う道が無かったとき。
NO_OTHER_ROAD_REASON = "別の道がありません"
#: 経由地・目的地を通る経路を結べなかったとき。
UNREACHABLE_POINTS_REASON = (
    f"指定した経由地・目的地を通る経路が見つかりませんでした。地点や「{_ROAD_SETTINGS_TAB}」の設定を変えてお試しください。"
)
#: 必ず通る道の、押した点どうしを道でつなげなかったとき。
UNCONNECTED_ROAD_REASON = f"押した所を道でつなげませんでした。押す所や「{_ROAD_SETTINGS_TAB}」の設定を変えてお試しください。"


class RoadLineRefusal(Enum):
    """道をつなぐ口が線を返せない理由。値は利用者へ見せる文で、状態コードは口が種類で決める。"""

    BUSY = GENERATION_BUSY_MESSAGE
    SEARCH_AREA_TOO_LARGE = SEARCH_AREA_TOO_LARGE_REASON
    UNCONNECTED = UNCONNECTED_ROAD_REASON


#: 経由地を置かずに、目的地までの経路を結べなかったとき。
UNREACHABLE_DESTINATION_REASON = (
    f"指定した目的地までの経路が見つかりませんでした。地点や「{_ROAD_SETTINGS_TAB}」の設定を変えてお試しください。"
)


#: 1件の検索の時間の上限までに、1本も見つからなかったとき。
OUT_OF_TIME_REASON = "時間内にルートを作れませんでした。距離を短くするか、経由地・目的地を出発地に近づけてお試しください。"

#: 指定した距離ではどうしても着けず、距離の指定が無いものとしてルートを出した時。
TOO_FAR_FOR_LENGTH_NOTICE = "指定した距離では着けません。"


def no_route_of_length_reason(distance_km: float, closes_alone: bool) -> str:
    """長さの指定に合う経路が1本も無かったとき。`closes_alone`は経由地も目的地も置かない周回か。"""
    if closes_alone:
        return (
            "この距離の周回は見つかりませんでした。"
            f"距離や「{_ROAD_SETTINGS_TAB}」の設定を変えてお試しください。"
        )
    return (
        f"置いた地点を通って全長{distance_km:.1f}km前後になる経路が見つかりませんでした。"
        f"距離や地点、「{_ROAD_SETTINGS_TAB}」の設定を変えてお試しください。"
    )
