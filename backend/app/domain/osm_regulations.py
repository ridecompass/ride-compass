"""OSM のタグから、自転車に効く交通規制（`domain/traffic_regulation.py`）を作る判断。ルートと所要時間は、誤りを直す道がある OSM の
規制だけで決める（JARTIC の規制は表に出どころ`jartic`で残し、ルートと所要時間は読まない）。作る規制は次のとおりで、OSM に書く方法の無い規制（歩行者用道路・踏切の車両通行禁止・
徐行場所）は作らない。一時停止の点（`highway=stop`）も規制にしない（停止要因の点として数える）。

- 一方通行: `oneway`（`oneway:bicycle`が自転車について上書きする）と`oneway:conditional`。上下線の片側・ランプ・環状交差点は物理の
  通行方向（`way_directions.direction`）で既に片向きなので作らない。`oneway:bicycle`のある道は、自転車の向きがそれで決まるので、
  車の時間帯（`oneway:conditional`）を読まない。
  向きつきの決まり（`access`・`vehicle`・`bicycle`に`:forward`・`:backward`を付けた鍵。forward は道の形の向き）で自転車が片方の向きだけ
  通れる道も、一方通行にする。向きつきの決まりは、同じ乗り物の向きの無い決まりをその向きでだけ上書きする——向きつきの閉じる値は
  その向きを閉じ、向きつきの許す値は向きの無い閉じる値からその向きを開く（https://wiki.openstreetmap.org/wiki/Conditional_restrictions の
  「向きつきの決まりは、同じ乗り物の向きの無い決まりを上書きする」）。向きつきの決まりは`oneway:bicycle`では外れず（`oneway:bicycle`が
  外すのは`oneway`だけ）、向きつきの開く値は一方通行を外さない（https://wiki.openstreetmap.org/wiki/Key:oneway の「一方通行の例外は、
  通行の決まりでなく一方通行のタグで書く」）。
- 通行止め: `access`・`vehicle`・`bicycle`の閉じる値（`_CLOSED_VALUES`。私道も、ルートで案内する場面が無いので通行止めに含める）と、その
  `:conditional`。`bicycle`は自転車について一番狭い対象で、許す値（`yes`・`destination`等）も閉じる値も広い対象のタグを上書きする。
  `bicycle=no`は法の決まりの自転車通行禁止が読むので作らない。向きつきの決まりと一方通行のタグを合わせて通れる向きが残らない道
  （両方の向きを閉じる道・一方通行のタグと逆の向きを閉じる道）も通行止めにする。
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
from dataclasses import dataclass

from app.domain.traffic import (
    BICYCLE_ALLOWED_VALUES, DIRECTION_BACKWARD, DIRECTION_BOTH, DIRECTION_FORWARD, DIRECTION_KEYS, ONEWAY_KEYS, tag_direction)
from app.domain.traffic_regulation import RegulationKind, RegulationSlot, excepting

#: 通行止めとして読む値。農林業・配達の車だけに許す値は、自転車には通行止めと同じ。
_CLOSED_VALUES = frozenset({"no", "private", "agricultural", "forestry", "delivery"})
#: 自転車に通行を許す値（時間の無い`bicycle`も、時間帯つきの値も同じに読む）。
_OPEN_VALUES = BICYCLE_ALLOWED_VALUES | {"permit", "destination"}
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

#: 道から規制を作るときに読むタグ（どれも無い道は規制を持たない）。
READ_KEYS: tuple[str, ...] = (
    *DIRECTION_KEYS, *_CLOSURE_KEYS, _BICYCLE_KEY, *(key + CONDITIONAL_SUFFIX for key in (*ONEWAY_KEYS, *_CLOSURE_KEYS, _BICYCLE_KEY)),
    *(f"{key}:{direction}" for key in (*_CLOSURE_KEYS, _BICYCLE_KEY) for direction in _TRAVEL_DIRECTIONS))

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
            on = [excepting(slot, removed[0]) for slot in base]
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


def _closed(tags: Mapping[str, str]) -> bool:
    """時間の無いタグ`tags`が、自転車をいつでも閉じるか。自転車を許す・閉じる`bicycle`は広い対象のタグを上書きし、どちらでもない
    `bicycle`の値（`dismount`等）は広い対象のタグを残す。"""
    bicycle = tags.get(_BICYCLE_KEY)
    if bicycle in _OPEN_VALUES or bicycle in _CLOSED_VALUES:
        return bicycle in _CLOSED_VALUES
    _, decisive = _narrower(_CLOSURE_KEYS, tags)
    return decisive is not None and tags[decisive] in _CLOSED_VALUES


def _open_directions(tags: Mapping[str, str]) -> tuple[str, ...]:
    """時間の無いタグで自転車が通れる向き（`_TRAVEL_DIRECTIONS`のうち）。向きごとに、向きつきの鍵（`<鍵>:<向き>`）が同じ乗り物の
    向きの無い鍵を上書きした値で読む。"""
    return tuple(direction for direction in _TRAVEL_DIRECTIONS if not _closed({
        key: value for key in (*_CLOSURE_KEYS, _BICYCLE_KEY)
        if (value := tags.get(f"{key}:{direction}", tags.get(key))) is not None}))


def _closure(tags: Mapping[str, str], conditionals: Conditionals, always: bool) -> tuple[OsmRegulation | None, bool]:
    """通行止めの規制と、読めない時間帯つきの値があったか。`always`は、時間の無いタグで自転車が通れる向きが無いか。"""
    bicycle = tags.get(_BICYCLE_KEY)
    if bicycle == "no":
        return None, False
    # 自転車を許す・閉じる`bicycle`は、広い対象のタグを時間帯つきの値ごと上書きする。
    narrower, _ = _narrower(_CLOSURE_KEYS, tags)
    layers = _layers((() if bicycle in _OPEN_VALUES or bicycle in _CLOSED_VALUES else narrower) + (_BICYCLE_KEY,), conditionals)
    slots, unreadable = _timed(always, layers, lambda _key, value: (
        True if value in _CLOSED_VALUES else False if value in _OPEN_VALUES else None))
    return (None if slots is None else OsmRegulation(RegulationKind.TRAFFIC_CLOSURE, None, slots)), unreadable


def _one_way(tags: Mapping[str, str], conditionals: Conditionals, physical: str, decided_by: str | None,
             tagged: str | None, opened: tuple[str, ...]) -> tuple[OsmRegulation | None, bool]:
    """一方通行の規制と、読めない時間帯つきの値があったか。`physical`は物理の通行方向、`decided_by`は道の通行方向を決めたタグ
    （`domain/traffic.py: DIRECTION_RULES`の引き当てで当たったタグ。当たらなければNone）、`tagged`はその向き、`opened`は時間の無い
    タグで自転車が通れる向き。時間帯つきの値は、値が一方通行の値のタグ（`ONEWAY_KEYS`）のうち、決めたタグとそれより自転車について
    狭い対象のタグのものを読む。

    向きつきの決まりが片方の向きだけを開く道は、一方通行のタグの向きがそれと同じか両方向なら、いつでも効く一方通行にする（閉じる向きは
    一方通行のタグの時間帯によらず閉じる）。"""
    if physical != DIRECTION_BOTH:
        return None, False
    if len(opened) == 1 and tagged in (DIRECTION_BOTH, *opened):
        return OsmRegulation(RegulationKind.ONE_WAY, opened[0] == DIRECTION_BACKWARD, ()), False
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


def way_regulations(tags: Mapping[str, str], conditionals: Conditionals, physical: str,
                    decided_by: str | None) -> tuple[list[OsmRegulation], int]:
    """道の時間の無いタグ`tags`と時間帯つきの値`conditionals`（`READ_KEYS`の値。物理の通行方向は`physical`、通行方向を決めたタグは
    `decided_by`）から作る規制と、読めなかった時間帯つきの値を持つ規制の数。読めない値があっても、時間の無いタグで決まる規制（いつでも効く）は作る。

    時間の無いタグで通れる向きが、一方通行のタグの向きに1つも無い道は、いつでも効く通行止めにし、一方通行を作らない。"""
    tagged = DIRECTION_BOTH if decided_by is None else tag_direction(decided_by, tags[decided_by])
    opened = _open_directions(tags)
    closure = _closure(tags, conditionals, not any(tagged in (DIRECTION_BOTH, direction) for direction in opened))
    built = [closure]
    if closure[0] is None or closure[0].slots:
        built.append(_one_way(tags, conditionals, physical, decided_by, tagged, opened))
    return [regulation for regulation, _ in built if regulation is not None], sum(unreadable for _, unreadable in built)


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
