"""地図の参考の層: 警察の台帳（JARTIC）の写しの交通規制を、道路網の区間に当てたとおりに描くフィーチャーと、押したときの文。

ルートと所要時間は JARTIC の規制を読まない（`domain/traffic_regulation.py: RegulationSource`）。この層は見せるだけで、規制が通る時刻に
効くかを判断しない——時間帯つきの規制もいつも描き、条件を文で出す。描くのは普通自転車も対象の組を持つ規制だけ。
"""

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass

from app.domain.road_features import HIGHWAY_PROPERTY, ONE_WAY_AGAINST, ONE_WAY_ALONG, ONE_WAY_PROPERTY
from app.domain.traffic_regulation import (
    HOLIDAY_BIT,
    MINUTES_PER_DAY,
    REGULATION_SPECS,
    WEEKDAY_BITS,
    RegulationKind,
    RegulationPlace,
    RegulationSlot,
    excepts_bicycles,
)

#: タイルが規制の種類（`RegulationKind`の値）を載せるプロパティ。
REFERENCE_KIND_PROPERTY = "reference-kind"
#: 押したときに出す、規制1件の条件の文を載せるプロパティ。
REFERENCE_TEXT_PROPERTY = "reference-text"
#: 時刻で効き方が変わる規制に載せるプロパティ（値は1）。
REFERENCE_TIMED_PROPERTY = "reference-timed"

_WEEKDAY_NAMES = "月火水木金土日"


@dataclass(frozen=True)
class ReferenceHit:
    """区間に当たった JARTIC の規制1件の当たり（曲がる所は入る区間）。`shape`は描く形（区間の線か、向きに通って着く端の点。経度・緯度の
    WKB）。`forward`は規制が効く向き（`edge_traffic_regulations.forward`）。`highway`は区間の道の種別（地図が、道を描く太さの外へ
    ずらして描くため）。"""

    regulation_id: str
    kind: RegulationKind
    place: RegulationPlace
    osm_way_id: int
    segment_index: int
    forward: bool | None
    highway: str | None
    shape: bytes


def _clock(minutes: int) -> str:
    return f"{minutes // 60}:{minutes % 60:02d}"


def _hours_text(start: int | None, end: int | None) -> str:
    if start is None or end is None or (start == 0 and end == MINUTES_PER_DAY):
        return ""
    return f"{_clock(start)}〜{'翌' if end <= start else ''}{_clock(end)}"


def _days_text(days: int | None) -> str:
    if days is None or days & WEEKDAY_BITS == WEEKDAY_BITS:
        return ""
    runs: list[list[int]] = []
    for weekday in (w for w in range(7) if days & (1 << w)):
        if runs and runs[-1][1] == weekday - 1:
            runs[-1][1] = weekday
        else:
            runs.append([weekday, weekday])
    names = [_WEEKDAY_NAMES[a] if a == b else f"{_WEEKDAY_NAMES[a]}{'・' if b == a + 1 else '〜'}{_WEEKDAY_NAMES[b]}"
             for a, b in runs]
    return "・".join([*names, *(["休日"] if days & HOLIDAY_BIT else [])])


def _period_text(start: int | None, end: int | None) -> str:
    if start is None or end is None:
        return ""
    return f"{start // 100}月{start % 100}日〜{end // 100}月{end % 100}日"


def _condition(hours: tuple[int | None, int | None], days: int | None, period: tuple[int | None, int | None]) -> str:
    return " ".join(part for part in (_period_text(*period), _days_text(days), _hours_text(*hours)) if part)


def _slot_text(slot: RegulationSlot) -> str:
    text = _condition((slot.hours_from, slot.hours_to), slot.days, (slot.period_from, slot.period_to)) or "いつも"
    excluded = _condition((slot.except_hours_from, slot.except_hours_to), slot.except_days,
                          (slot.except_period_from, slot.except_period_to))
    return f"{text}（{excluded}を除く）" if excluded else text


def reference_text(kind: RegulationKind, slots: Sequence[RegulationSlot]) -> str:
    """規制1件の、普通自転車も対象の組の条件の文（例: 「通行止め: 月〜金 7:30〜9:00（自転車も対象）」）。組を持たない規制はいつも効く。"""
    conditions = dict.fromkeys(_slot_text(slot) for slot in slots if slot.applies_to_bicycles) or {"いつも": None}
    return f"{REGULATION_SPECS[kind].label}: {'／'.join(conditions)}（自転車も対象）"


def reference_features(hits: Iterable[ReferenceHit], slots: Mapping[str, Sequence[RegulationSlot]]
                       ) -> tuple[list[str], list[bytes], dict[str, dict[str, str | float]]]:
    """参考の層のタイルのフィーチャーの鍵・形・プロパティ（`infrastructure/road_graph_repository.py: get_road_feature_tile_mvt`の引数）。
    いつでも普通自転車を対象にしない規制（`excepts_bicycles`）は描かない。曲がる所の規制は、出る区間ごとの当たりを入る区間の1つにまとめる。"""
    keys: list[str] = []
    shapes: list[bytes] = []
    values: dict[str, dict[str, str | float]] = {}
    for hit in hits:
        regulation_slots = slots.get(hit.regulation_id, ())
        key = f"{hit.regulation_id}/{hit.osm_way_id}/{hit.segment_index}"
        if excepts_bicycles(regulation_slots) or key in values:
            continue
        properties: dict[str, str | float] = {
            REFERENCE_KIND_PROPERTY: hit.kind.value, REFERENCE_TEXT_PROPERTY: reference_text(hit.kind, regulation_slots)}
        if hit.highway is not None:
            properties[HIGHWAY_PROPERTY] = hit.highway
        if any(slot.applies_to_bicycles and not slot.time_invariant for slot in regulation_slots):
            properties[REFERENCE_TIMED_PROPERTY] = 1
        if hit.place is RegulationPlace.EDGE and hit.forward is not None:
            # 規制が効くのは`forward`の向きなので、通れるのはその逆。
            properties[ONE_WAY_PROPERTY] = ONE_WAY_AGAINST if hit.forward else ONE_WAY_ALONG
        keys.append(key)
        shapes.append(hit.shape)
        values[key] = properties
    return keys, shapes, values
