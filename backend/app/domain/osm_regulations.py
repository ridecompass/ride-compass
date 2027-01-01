"""OSM のタグから、自転車に効く交通規制（`domain/traffic_regulation.py`）を作る判断。ルートと所要時間は、誤りを直す道がある OSM の
規制だけで決める（JARTIC の規制は表に出どころ`jartic`で残し、ルートと所要時間は読まない）。作る規制は次のとおりで、OSM に書く方法の無い規制（歩行者用道路・踏切の車両通行禁止・
徐行場所）は作らない。一時停止の点（`highway=stop`）も規制にしない（停止要因の点として数える）。

- 一方通行: `oneway`（`oneway:bicycle`が自転車について上書きする）と`oneway:conditional`。上下線の片側・ランプ・環状交差点は物理の
  通行方向（`way_directions.direction`）で既に片向きなので作らない。`oneway:bicycle`のある道は、自転車の向きがそれで決まるので、
  車の時間帯（`oneway:conditional`）を読まない。
  向きつきの決まり（`access`・`vehicle`・`bicycle`に`:forward`・`:backward`を付けた鍵。forward は道の形の向き）は、同じ乗り物の
  向きの無い決まりを、その向きでだけ上書きする（その向きでの同じ乗り物の時間帯つきの値と、向きつきの時間帯つきの値は読めないと
  数える）——向きつきの閉じる値はその向きを閉じ、向きつきの許す値は向きの無い
  閉じる値からその向きを開く（https://wiki.openstreetmap.org/wiki/Conditional_restrictions の「向きつきの決まりは、同じ乗り物の
  向きの無い決まりを上書きする」）。向きつきの決まりは`oneway:bicycle`では外れず（`oneway:bicycle`が外すのは`oneway`だけ）、向きつきの
  開く値は一方通行を外さない（https://wiki.openstreetmap.org/wiki/Key:oneway の「一方通行の例外は、通行の決まりでなく一方通行の
  タグで書く」）。
- 通行止め: `access`・`vehicle`・`bicycle`の閉じる値（`_CLOSED_VALUES`。`bicycle=no`を含む。私道と、客だけ（`customers`）・許可が
  要る（`permit`）道も、通り抜けに使わず、ルートで案内する場面が無いので通行止めに含める）と、その`:conditional`。
  `bicycle`は自転車について一番狭い対象で、許す値（`yes`・`destination`等）も閉じる値も
  広い対象のタグを上書きする。
- 向きごとの合わせ方: 向きごとに、通行止めのタグ（向きつきの決まりで上書きしたもの）と一方通行のタグがその向きを閉じる時間を
  合わせる。両方の向きが閉じる時間を通行止めにし、片方の向きだけが閉じる時間を、その向きを閉じる一方通行にする。両方の向きが
  別の時間帯に閉じる道は、両方が閉じる時間を組の並びで表せない（規制は道1本に種類ごとに1つ）ので、規制を作らず読めないと数える。
- 曲がる所の禁止: 曲がりの禁止の関係（`type=restriction`。https://wiki.openstreetmap.org/wiki/Relation:restriction）の`restriction`は
  自転車にも効くと読み（OSM の説明は既定の対象を書かない。日本の指定方向外進行禁止・転回禁止の標識は、補助標識で除かない限り
  軽車両にも効く）、`except`に`bicycle`があれば作らない。乗り物別の鍵は`restriction:vehicle`と`restriction:bicycle`だけを読み
  （狭い対象の鍵が先に効く）、自動車向けだけの関係は作らない。時間は`:conditional`で読み、非推奨の`day_on`・`hour_on`等の関係は作らない。

タグの値は、前後の空白を落とした小文字で受け取る（読む側が道の向きの引き当てと同じ比べ方にそろえて渡す）。時間帯つきの値
（`<タグ>:conditional`）は、取り込む側（`infrastructure/osm_conditional.py`）が値と条件の組の並びへ解いて、元のタグの鍵ごとに渡す。

**読めない時間帯つきの値の規制は作らない**——読めない値をいつでも効く規制にすると、時間外も塞ぐ（JARTIC の時間帯の欠けと同じ誤り）。
**狭い対象のタグの時間帯つきの値は、自分の時間帯でだけ広い対象のタグの値を上書きする**（広い対象のタグの時間帯は、狭い対象のタグの
時間帯の外では残る）。時間の無い狭い対象のタグは、広い対象のタグを時間帯つきの値ごと上書きする。
"""

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace

from app.domain.traffic import (
    BICYCLE_ALLOWED_VALUES, DIRECTION_BACKWARD, DIRECTION_BOTH, DIRECTION_FORWARD, DIRECTION_KEYS, ONEWAY_KEYS, tag_direction,
    travel_allowed)
from app.domain.traffic_regulation import RegulationKind, RegulationSlot, except_fields

#: 通行止めとして読む値。農林業・配達の車だけに許す値は、自転車には通行止めと同じ。客だけ・許可の要る道は通り抜けに使わない
#: （https://wiki.openstreetmap.org/wiki/Tag:access%3Dcustomers ）。
_CLOSED_VALUES = frozenset({"no", "private", "agricultural", "forestry", "delivery", "customers", "permit"})
#: 自転車に通行を許す値（時間の無い`bicycle`も、時間帯つきの値も同じに読む）。
_OPEN_VALUES = BICYCLE_ALLOWED_VALUES | {"destination"}
#: 通行止めを読むタグ。後ろのタグほど自転車について先に効く（OSM はより狭い対象のタグが広い対象のタグを上書きする）。
_CLOSURE_KEYS = ("access", "vehicle")
_BICYCLE_KEY = "bicycle"
#: 向きつきの決まりの鍵（`<鍵>:<向き>`）の向き。値は通行方向の値と同じ綴りで、道の形の向きに通る（forward）か逆か。
_TRAVEL_DIRECTIONS = (DIRECTION_FORWARD, DIRECTION_BACKWARD)
#: 時間帯つきの値の鍵の接尾辞（`<タグ>:conditional`）。
CONDITIONAL_SUFFIX = ":conditional"

_RESTRICTION_KEY = "restriction"
#: 曲がりの禁止を読む鍵。後ろの鍵ほど自転車について狭い対象で、先に効く（`restriction:<乗り物>`は、その乗り物にだけ効く）。
_RESTRICTION_KEYS = (_RESTRICTION_KEY, _RESTRICTION_KEY + ":vehicle", _RESTRICTION_KEY + ":" + _BICYCLE_KEY)
_EXCEPT_KEY = "except"
#: 時間の古い書き方の鍵（OSM の説明で 2013年から非推奨）。読まない。
_OLD_TIME_KEYS = ("day_on", "day_off", "hour_on", "hour_off")
#: どの出口も禁じない値。
_NO_RESTRICTION = "none"
#: 曲がりの禁止の関係から作る規制の種類。
OSM_TURN_REGULATION_KIND = RegulationKind.TURN_PROHIBITION

#: 曲がりの禁止の関係から規制を作るときに読むタグ。
RESTRICTION_READ_KEYS: tuple[str, ...] = (
    *_RESTRICTION_KEYS, *(key + CONDITIONAL_SUFFIX for key in _RESTRICTION_KEYS), _EXCEPT_KEY, *_OLD_TIME_KEYS)

#: 曲がりの禁止の関係の、経由のメンバーの役割。
VIA_ROLE = "via"


def takes_restriction(tags: Mapping[str, str], members: Sequence[tuple[str, str, int]]) -> bool:
    """取込が曲がりの禁止のソースへ採る関係か（`members`はメンバーの並び（種類`n`・`w`・`r`, 役割, id））。採った関係はどれも、
    `type`が`restriction`で、経由のメンバーがちょうど1つの点である——派生は経由を点1つとして読み、曲がりをその点で当てる。経由が
    道の関係（https://wiki.openstreetmap.org/wiki/Relation:restriction ）は当て方を持たないので採らない。"""
    return tags.get("type") == "restriction" and [kind for kind, role, _ in members if role == VIA_ROLE] == ["n"]


#: 道から規制を作るときに読むタグ（どれも無い道は規制を持たない）。
READ_KEYS: tuple[str, ...] = (
    *DIRECTION_KEYS, *_CLOSURE_KEYS, _BICYCLE_KEY, *(key + CONDITIONAL_SUFFIX for key in (*ONEWAY_KEYS, *_CLOSURE_KEYS, _BICYCLE_KEY)),
    *(f"{key}:{direction}{suffix}" for key in (*_CLOSURE_KEYS, _BICYCLE_KEY) for direction in _TRAVEL_DIRECTIONS
      for suffix in ("", CONDITIONAL_SUFFIX)))

#: 組の並び。
Slots = tuple[RegulationSlot, ...]
#: 時間帯つきの値1つを解いたもの: （値, 当たる時間の組）の並び。
Conditional = tuple[tuple[str, Slots], ...]
#: 時間帯つきの値を、元のタグの鍵ごとに解いたもの。読めない書き方を含む値はNone。
Conditionals = Mapping[str, Conditional | None]

#: いつでも効く組。
_ALWAYS = RegulationSlot(True)


@dataclass(frozen=True)
class OsmRegulation:
    """OSM のタグから作る、道1本に効く規制。"""

    kind: RegulationKind
    #: 効く向き（区間の形の向きに通るときに効くなら真。`edge_traffic_regulations.forward`）。向きを持たない規制はNone。
    forward: bool | None
    #: 条件の組。空ならいつでも自転車に効く。
    slots: Slots


def _timed(always: bool, layers: Sequence[tuple[str, Conditional | None]],
           effect: Callable[[str, str], bool | None]) -> tuple[Slots | None, bool]:
    """時間の無いタグでいつも効くか`always`と、時間帯つきの値`layers`（元のタグの鍵と解いた値を、広い対象のタグから狭い対象のタグの順に）
    から、規制の条件の組（作らなければNone。空ならいつでも効く）と、読めない値があったか。`effect`は時間帯つきの値の鍵と値が、規制を
    効かせるか（真）・外すか（偽）・読めないか（None）。

    後の層は、自分の時間帯でだけ前の層までの規制を上書きする: 効かせる時間は組の和に足し、外す時間は組の除外の欄に持つ（除外は組1つに
    1つなので、外す時間が組1つに収まらないか、除外を持つ組から外すなら読めないと数える）。いつも効く規制に効かせる値は何も変えない。
    いつもは効かない規制の1つの層に効かせる値と外す値が混ざれば、後の値が前の値の時間を上書きするので組の和では表せず、読めないと数える。
    読めないときは、いつも効く規制ならいつでも効く規制にし、いつもは効かない規制は作らない。"""
    fallback = ((), True) if always else (None, True)
    # Noneは組を持たない（いつでも効く）規制。
    on: list[RegulationSlot] | None = None if always else []
    for key, rules in layers:
        if rules is None:
            return fallback
        effects = [(effect(key, value), slots) for value, slots in rules]
        if any(applies is None for applies, _ in effects):
            return fallback
        added = [slot for applies, slots in effects if applies for slot in slots]
        removed = [slot for applies, slots in effects if not applies for slot in slots]
        if on is not None:
            if added and removed:
                return fallback
            on = on + added
        if removed and on != []:
            base = [_ALWAYS] if on is None else on
            if len(removed) != 1 or removed[0].excludes or any(slot.excludes for slot in base):
                return fallback
            on = [replace(slot, **except_fields(removed[0])) for slot in base]
    if on is None:
        return (), False
    return (tuple(on) if on else None), False


def _layers(keys: Sequence[str], conditionals: Conditionals) -> list[tuple[str, Conditional | None]]:
    """鍵`keys`（広い対象から狭い対象の順）のうち、時間帯つきの値のあるものの層。"""
    return [(key, conditionals[key]) for key in keys if key in conditionals]


def _narrower(keys: tuple[str, ...], tags: Mapping[str, str]) -> tuple[tuple[str, ...], str | None]:
    """鍵`keys`（広い対象から狭い対象の順）のうち、時間の無いタグのある一番狭い鍵と、それより狭いか同じ対象の鍵（無ければ全部）。
    時間の無いタグは、それより広い対象のタグを時間帯つきの値ごと上書きする。"""
    present = [key for key in keys if key in tags]
    return (keys[keys.index(present[-1]):], present[-1]) if present else (keys, None)


def _toward(direction: str, tags: Mapping[str, str], conditionals: Conditionals) -> tuple[dict[str, str], Conditionals]:
    """向き`direction`に通るときに読む時間の無いタグと時間帯つきの値。向きつきの鍵（`<鍵>:<向き>`）は、同じ乗り物の向きの無い鍵を
    その向きで上書きする。向きつきの時間帯つきの値と、向きつきの鍵と同じ乗り物の向きの無い時間帯つきの値は、向きと時間のどちらの
    狭い対象が先に効くかを決めないので、その乗り物の時間帯つきの値を読めないものにする。"""
    directed = [key for key in (*_CLOSURE_KEYS, _BICYCLE_KEY) if f"{key}:{direction}" in tags]
    unread = [key for key in (*_CLOSURE_KEYS, _BICYCLE_KEY)
              if f"{key}:{direction}" in conditionals or key in directed and key in conditionals]
    return ({**tags, **{key: tags[f"{key}:{direction}"] for key in directed}},
            {**conditionals, **dict.fromkeys(unread)})


def _closure(tags: Mapping[str, str], conditionals: Conditionals) -> tuple[Slots | None, bool]:
    """通行止めのタグが自転車を閉じる条件の組（閉じなければNone。空ならいつでも）と、読めない時間帯つきの値があったか。"""
    bicycle = tags.get(_BICYCLE_KEY)
    # 自転車を許す・閉じる`bicycle`は、広い対象のタグを時間帯つきの値ごと上書きする。
    narrower, decisive = _narrower(_CLOSURE_KEYS, tags)
    bicycle_open = bicycle in _OPEN_VALUES
    bicycle_closed = bicycle in _CLOSED_VALUES
    layers = _layers((() if bicycle_open or bicycle_closed else narrower) + (_BICYCLE_KEY,), conditionals)
    always = bicycle_closed or decisive is not None and tags[decisive] in _CLOSED_VALUES and not bicycle_open
    return _timed(always, layers, lambda _key, value: (
        True if value in _CLOSED_VALUES else False if value in _OPEN_VALUES else None))


def always_closed(tags: Mapping[str, str], conditionals: Conditionals) -> bool:
    """通行止めのタグが、自転車をいつでも閉じるか（読めない時間帯つきの値は無いものとして読む）。"""
    return _closure(tags, conditionals)[0] == ()


def _one_way(tags: Mapping[str, str], conditionals: Conditionals, physical: str,
             decided_by: str | None) -> tuple[OsmRegulation | None, bool]:
    """一方通行のタグの規制と、読めない時間帯つきの値があったか。`physical`は物理の通行方向、`decided_by`は道の通行方向を決めたタグ
    （`domain/traffic.py: DIRECTION_RULES`の引き当てで当たったタグ。当たらなければNone）。時間帯つきの値は、値が一方通行の値の
    タグ（`ONEWAY_KEYS`）のうち、決めたタグとそれより自転車について狭い対象のタグのものを読む。"""
    if physical != DIRECTION_BOTH:
        return None, False
    tagged = DIRECTION_BOTH if decided_by is None else tag_direction(decided_by, tags[decided_by])
    rank = len(DIRECTION_KEYS) if decided_by is None else DIRECTION_KEYS.index(decided_by)
    # `ONEWAY_KEYS`は狭い対象のタグから並ぶ。
    layers = _layers([key for key in reversed(ONEWAY_KEYS) if DIRECTION_KEYS.index(key) <= rank], conditionals)
    # 規制の向き。タグで一方通行でなければ、時間帯つきの値の向きがそろうときだけ決まる。
    named = {tag_direction(key, value) for key, rules in layers for value, _ in rules or ()} - {DIRECTION_BOTH, None}
    direction = tagged if tagged != DIRECTION_BOTH else next(iter(named)) if len(named) == 1 else None

    def effect(key: str, value: str) -> bool | None:
        value_direction = tag_direction(key, value)
        if value_direction is None:
            return None
        return False if value_direction == DIRECTION_BOTH else True if value_direction == direction else None

    slots, unreadable = _timed(tagged != DIRECTION_BOTH, layers, effect)
    return (None if slots is None else OsmRegulation(RegulationKind.ONE_WAY, direction == DIRECTION_BACKWARD, slots)), unreadable


def _either(first: Slots | None, second: Slots | None) -> Slots | None:
    """どちらかの組が効く間に効く組（どちらも効かなければNone）。"""
    if first is None:
        return second
    if second is None:
        return first
    return first + second if first and second else ()


def way_regulations(tags: Mapping[str, str], conditionals: Conditionals, physical: str,
                    decided_by: str | None) -> tuple[list[OsmRegulation], int]:
    """道の時間の無いタグ`tags`と時間帯つきの値`conditionals`（`READ_KEYS`の値。物理の通行方向は`physical`、通行方向を決めたタグは
    `decided_by`）から作る規制と、読めなかった時間帯つきの値を持つ規制の数。読めない値があっても、時間の無いタグで決まる規制（いつでも効く）は
    作る。向きごとの合わせ方はモジュールの説明。"""
    one_way, one_way_unreadable = _one_way(tags, conditionals, physical, decided_by)
    closures = [_closure(*_toward(direction, tags, conditionals)) for direction in _TRAVEL_DIRECTIONS]
    unreadable = one_way_unreadable + any(failed for _, failed in closures)
    possible = dict(zip(_TRAVEL_DIRECTIONS, travel_allowed(physical), strict=True))
    # 一方通行のタグが閉じる向きと、その組。
    one_way_closes = {} if one_way is None else {DIRECTION_FORWARD if one_way.forward else DIRECTION_BACKWARD: one_way.slots}
    # 向きごとの、自転車がその向きに通れない条件の組。物理で通れない向きはいつでも通れない。
    closed = {direction: _either(slots, one_way_closes.get(direction)) if possible[direction] else ()
              for direction, (slots, _) in zip(_TRAVEL_DIRECTIONS, closures, strict=True)}
    # 両方の向きが閉じる組。片方がいつでもか、片方の組の並びがもう片方に含まれるときだけ決まる。
    forward, backward = closed.values()
    if forward is None or backward is None:
        both = None
    elif not forward or not backward:
        both = forward or backward
    elif set(forward) <= set(backward):
        both = forward
    elif set(backward) <= set(forward):
        both = backward
    else:
        return [], unreadable + 1
    built = [] if both is None else [OsmRegulation(RegulationKind.TRAFFIC_CLOSURE, None, both)]
    built += [OsmRegulation(RegulationKind.ONE_WAY, direction == DIRECTION_FORWARD, slots) for direction, slots in closed.items()
              if possible[direction] and slots is not None and slots != both]
    return built, unreadable


@dataclass(frozen=True)
class OsmTurnRestriction:
    """OSM の曲がりの禁止の関係1本から作る、自転車に効く曲がる所の禁止。"""

    #: 真なら、経由の点から出る出口のうち`to`の道へ出るもののほかを全部禁じる（`only_*`）。偽なら`to`の道へ出る出口を禁じる（`no_*`）。
    mandatory: bool
    #: 条件の組。空ならいつでも自転車に効く。
    slots: Slots


def _mandatory(value: str) -> bool | None:
    """曲がりの禁止の値が、ほかの出口を禁じる値（`only_*`）か、その出口を禁じる値（`no_*`）か。どちらでもなければNone。"""
    return True if value.startswith("only_") else False if value.startswith("no_") else None


def turn_restriction(tags: Mapping[str, str], conditionals: Conditionals) -> tuple[OsmTurnRestriction | None, bool]:
    """曲がりの禁止の関係の時間の無いタグ`tags`と時間帯つきの値`conditionals`（`RESTRICTION_READ_KEYS`の値）から作る規制と、読めない値が
    あったか（読み方はモジュールの説明）。"""
    if _BICYCLE_KEY in (value.strip() for value in tags.get(_EXCEPT_KEY, "").split(";")):
        return None, False
    if any(key in tags for key in _OLD_TIME_KEYS):
        return None, True
    narrower, decisive = _narrower(_RESTRICTION_KEYS, tags)
    layers = _layers(narrower, conditionals)
    always = decisive is not None and tags[decisive] != _NO_RESTRICTION
    values = [tags[decisive]] if always and decisive is not None else []
    values += [value for _, rules in layers for value, _ in rules or () if value != _NO_RESTRICTION]
    kinds = {_mandatory(value) for value in values}
    if not kinds:
        return None, any(rules is None for _, rules in layers)
    if len(kinds) != 1 or None in kinds:
        return None, True
    mandatory = True in kinds
    slots, unreadable = _timed(always, layers, lambda _key, value: (
        False if value == _NO_RESTRICTION else True if _mandatory(value) is mandatory else None))
    return (None if slots is None else OsmTurnRestriction(mandatory, slots)), unreadable
