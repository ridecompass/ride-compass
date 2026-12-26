"""JARTIC の交通規制の生データを読む副問い合わせと、配布のコード・列を値へ戻す読み替え。"""

import json

import shapely
from shapely.geometry import MultiPoint

from app.domain.material_sql import sql_literals
from app.domain.traffic import sql_literal
from app.domain.jartic_acceptance import JarticDays, JarticSlot, JarticVehicles
from app.domain.traffic_regulation import (
    HOLIDAY_BIT,
    MINUTES_PER_DAY,
    REGULATION_SPECS,
    RegulationKind,
    RegulationPlace,
    RegulationShape,
    weekday_bits,
)
from app.infrastructure.source_models import SourceFeatureRow, Source


#: 交通規制の共通規制種別コード（配布元の説明書「拡張版標準フォーマット k_2.1」の共通コード表）→ 区間へ当てて時刻で効き方を決める
#: 規制の種類。4・5・8 は通行止め（配布の「県別規制種別名称」では、4 は通行禁止、5 は大型自動車等通行止め・車両通行止め、8 は
#: 歩行者等通行止めの名前で出る）。7 は踏切道の車両通行禁止、12 は指定方向外進行禁止、63 は一時停止。どれも、自転車が対象かは組ごとの対象車両で決まる。
REGULATION_KIND_CODES: dict[str, RegulationKind] = {
    "1": RegulationKind.PEDESTRIAN_ROAD,
    "4": RegulationKind.TRAFFIC_CLOSURE,
    "5": RegulationKind.TRAFFIC_CLOSURE,
    "8": RegulationKind.TRAFFIC_CLOSURE,
    "11": RegulationKind.ONE_WAY,
    "12": RegulationKind.TURN_PROHIBITION,
    "7": RegulationKind.RAILWAY_CROSSING_CLOSURE,
    "63": RegulationKind.STOP,
}
#: 交通規制の点・線・面コード → 配布の形。
REGULATION_SHAPE_CODES: dict[str, RegulationShape] = {
    "1": RegulationShape.POINT, "2": RegulationShape.LINE, "3": RegulationShape.AREA}

#: 交差点の手前の点の規制（曲がる所・一時停止）の進入方向の座標の列。進入方向の点は、配布によって規制地点の先・手前・重なる点の
#: どれでも書かれる。
_APPROACH_COLUMN = "進入方向(座標)"


def jartic_points(text: str) -> list[tuple[float, float]]:
    """配布の座標の列（`経度 緯度;経度 緯度;…`。空なら点が無い）の点の並び。"""
    return [(float(lon), float(lat)) for lon, lat in (point.split() for point in text.split(";") if point.strip())]


def jartic_approach_wkb(attrs: dict[str, str]) -> bytes | None:
    """配布の行`attrs`の進入方向の点の集まり（WKB。生データの`payload`に置き、段が形として読む）。進入方向は交差点の手前の点の規制
    （当たる場所が区間でない種類）だけが持ち、ほかの種類と点の無い行は値が無い。読めない座標は`ValueError`。"""
    kind = REGULATION_KIND_CODES.get(attrs.get("共通規制種別コード", ""))
    if kind is None or REGULATION_SPECS[kind].place is RegulationPlace.EDGE:
        return None
    points = jartic_points(attrs.get(_APPROACH_COLUMN) or "")
    return shapely.to_wkb(MultiPoint(points)) if points else None


#: 「指定・禁止方向の別コード」を説明書の逆に読む都道府県（配布の CSV の列「都道府県コード」。警察の番号で、配布の一覧の ID の
#: JIS の都道府県コードとは違う——群馬は 11、埼玉は 12）。説明書では 1（禁止）は点の並びの逆が走れる向き、
#: 2（指定）は点の並びが走れる向き（3.5.2・NO.24・NO.40）。群馬（11）は、OSM の普通の道の一方通行の向きと比べると 95% が逆で、
#: 配布の中には向きを確かめる根拠が無い。都道府県ごとの差をコードで吸収しない方針の、ただ1つの例外（docs/architecture/data-sources.md
#: 「交通規制情報（JARTIC）」）。JARTIC へ知らせて直れば外す。
_REVERSED_DIRECTION_PREFECTURES = frozenset({"11"})
_TRAVEL_ALONG_SQL = (
    "(CASE attrs->>'指定・禁止方向の別コード' WHEN '2' THEN true WHEN '1' THEN false END)"
    f" <> (attrs->>'都道府県コード' IN ({sql_literals(sorted(_REVERSED_DIRECTION_PREFECTURES))}))"
)

#: 交通規制の条件の組の欄（`{i}`が組の番号）。中立の名前 → 配布の列の名前。
_JARTIC_SLOT_COLUMNS = {
    "hours_from": "規制時間{i}_開始", "hours_to": "規制時間{i}_終了", "days": "規制曜日コード{i}",
    "period_from": "対象期間{i}_開始", "period_to": "対象期間{i}_終了",
    "except_hours_from": "除外時間{i}_開始", "except_hours_to": "除外時間{i}_終了", "except_days": "除外曜日コード{i}",
    "except_period_from": "除外期間{i}_開始", "except_period_to": "除外期間{i}_終了",
}
#: 車両のコードの欄。区分 A〜D を順に配列にする。
_JARTIC_VEHICLE_COLUMNS = {"vehicles": "対象車両コード{i}_{c}", "except_vehicles": "除外車両コード{i}_{c}"}
#: 組の番号。
_JARTIC_SLOTS = range(1, 6)


#: 条件の組の欄を、生データの行ごとに1回で引く（`jsonb_to_record`）。欄ごとに`attrs->>`で引くと、欄の数だけ JSON を
#: 引き直し、条件の組の90欄で1行ずつ重くなる（実測: 規制 198,471件で、欄ごとに引くと 74.6秒・1回で引くと 8.1秒。中身は同じ）。
_JARTIC_RECORD_COLUMNS = (
    *(column.format(i=i) for i in _JARTIC_SLOTS for column in _JARTIC_SLOT_COLUMNS.values()),
    *(column.format(i=i, c=c) for i in _JARTIC_SLOTS for column in _JARTIC_VEHICLE_COLUMNS.values() for c in "ABCD"),
)
_JARTIC_RECORD = "jsonb_to_record(attrs) AS x({})".format(", ".join(f'"{column}" text' for column in _JARTIC_RECORD_COLUMNS))


def _jartic_text(column: str) -> str:
    """配布の列`column`（`_JARTIC_RECORD_COLUMNS`のどれか）の値（無ければ空文字列）。"""
    return f"""coalesce(x."{column}", '')"""


def _jartic_slot_sql(i: int) -> str:
    fields = [f"{sql_literal(name)}, {_jartic_text(column.format(i=i))}" for name, column in _JARTIC_SLOT_COLUMNS.items()]
    fields += [f"{sql_literal(name)}, jsonb_build_array({', '.join(_jartic_text(column.format(i=i, c=c)) for c in 'ABCD')})"
               for name, column in _JARTIC_VEHICLE_COLUMNS.items()]
    return f"jsonb_build_object({', '.join(fields)})"


#: 区分 D の車両のコードの「その他」（説明書の共通コード表の対象コード44）。
_OTHER_VEHICLES_D = "100000000000000"


#: JARTIC の交通規制（1件=1つの規制の点・線・面）。`kind`は共通規制種別コード、`shape`は配布の形（`RegulationShape`の値）、`prefecture`は配布の都道府県コード、
#: `travel_along`は向きを持つ規制の走れる向きが線の点の並びの向きか（逆なら偽、別コードが読めなければ値が無い）、`slots`は条件の組の
#: jsonb の配列（組ごとに`_JARTIC_SLOT_COLUMNS`と`_JARTIC_VEHICLE_COLUMNS`の名前の欄を持ち、空の欄は空文字列。
#: `jartic_slots`が値へ読み替える）、`approach`は交差点の手前の点の規制（曲がる所・一時停止）の進入方向の点の集まり（取込が`jartic_approach_wkb`で
#: `payload`に置いたもの。点が無ければ値が無い）。配布の CSV の列の名前はここだけが名指す。
JARTIC_REGULATIONS_SOURCE_SQL = (
    "(SELECT natural_key AS regulation_id, attrs->>'共通規制種別コード' AS kind,"
    " (CASE attrs->>'点・線・面コード' {} END) AS shape,".format(
        " ".join(f"WHEN '{code}' THEN '{shape.value}'" for code, shape in REGULATION_SHAPE_CODES.items())) +
    " attrs->>'都道府県コード' AS prefecture,"
    f" {_TRAVEL_ALONG_SQL} AS travel_along,"
    f" jsonb_build_array({', '.join(_jartic_slot_sql(i) for i in _JARTIC_SLOTS)}) AS slots,"
    " ST_GeomFromWKB(payload, 4326) AS approach, geom"
    f" FROM {SourceFeatureRow.__tablename__} CROSS JOIN LATERAL {_JARTIC_RECORD} WHERE source = '{Source.JARTIC_REGULATION}')"
)

def _minutes(hours: str, *, end: bool = False) -> int | None:
    """規制時間（時分をつないだ数字。先頭の0は書かれることも書かれないこともある。「800」「0730」「2400」）を0:00からの分へ。
    空ならNone。0:00と24:00は同じ時刻で、始まりならその日の始まり（0）、終わりならその日の終わり（24:00）。"""
    if not hours:
        return None
    minutes = (int(hours) // 100 * 60 + int(hours) % 100) % MINUTES_PER_DAY
    return MINUTES_PER_DAY if end and minutes == 0 else minutes


#: 「その他（規制内容を参照）」の規制曜日コード（説明書の共通コード表の99と、配布が書く9999）。
_OTHER_DAYS = frozenset({99, 9999})
#: 規制曜日コード → 曜日の印（`domain/traffic_regulation.py: RegulationSlot.days`）。休日は国民の祝日に関する法律の休日。
_DAY_CODES: dict[int, int] = {
    1: weekday_bits(5, 6),  # 土曜・日曜
    2: weekday_bits(5, 6) | HOLIDAY_BIT,  # 土曜・日曜・休日
    3: weekday_bits(6) | HOLIDAY_BIT,  # 日曜・休日
    4: weekday_bits(5),  # 土曜日
    5: weekday_bits(6),  # 日曜日
    6: HOLIDAY_BIT,  # 休日
}


def _days(code: str) -> JarticDays:
    """規制曜日コード。説明書に無いコードは断る（効く日を読み違えたまま区間へ当てない）。"""
    if not code:
        return JarticDays()
    if int(code) in _OTHER_DAYS:
        return JarticDays(other=True)
    if int(code) not in _DAY_CODES:
        raise ValueError(f"説明書に無い規制曜日コード: {code}")
    return JarticDays(_DAY_CODES[int(code)])


def _month_day(text: str) -> int | None:
    """期間（月日をつないだ数字。「719」「0401」）。空ならNone。"""
    return int(text) if text else None


def _has_digit(code: str, place: int) -> bool:
    """車両のコードは区分の中の車種ごとの位の数を足した10進数なので、車種を含むかは、その位が0でないかで分かる。
    `place`は1の位を1とする位置。"""
    return len(code) >= place and code[-place] != "0"


def _vehicles(codes: list[str]) -> JarticVehicles:
    """区分 A〜D の車両のコード。普通自転車を含むのは、区分 A の車両（自動車・原付・軽車両の全部）、区分 D の自転車、
    区分 D の軽車両のどれかに当たるとき。"""
    a, b, c, d = codes
    return JarticVehicles(written=any(codes), bicycle=_has_digit(a, 1) or _has_digit(d, 3) or _has_digit(d, 6),
                          other_only=not (a or b or c) and d == _OTHER_VEHICLES_D)


def jartic_slots(slots_json: str) -> list[JarticSlot]:
    """`JARTIC_REGULATIONS_SOURCE_SQL`の`slots`（JSON の文字列）を、配布の番号を読み替えた組へ。"""
    return [JarticSlot(
        hours_from=_minutes(slot["hours_from"]), hours_to=_minutes(slot["hours_to"], end=True), days=_days(slot["days"]),
        period_from=_month_day(slot["period_from"]), period_to=_month_day(slot["period_to"]),
        except_hours_from=_minutes(slot["except_hours_from"]), except_hours_to=_minutes(slot["except_hours_to"], end=True),
        except_days=_days(slot["except_days"]), except_period_from=_month_day(slot["except_period_from"]),
        except_period_to=_month_day(slot["except_period_to"]),
        vehicles=_vehicles(slot["vehicles"]), except_vehicles=_vehicles(slot["except_vehicles"]),
    ) for slot in json.loads(slots_json)]
