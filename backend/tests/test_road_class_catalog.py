"""道の区分を画面の設定で配る形（`domain/road_class_catalog.py: road_class_catalog`）を見る。

ここで見ないもの:
- 区分に道を振り分ける式と、地図の線の層の値 → `test_road_classes.py`
- 色そのものの作り方（`domain/display_palette.py`） → `test_display_palette.py`
- 表との往復と、応答のどこへ出るか → `test_road_class_admin_routes.py`
"""


from app.domain.hard_filters import HARD_FILTER_PROPERTY
from app.domain.legal_rules import DIRECTED_PROHIBITED_RULES, PROHIBITED_RULES
from app.domain.road_class_catalog import road_class_catalog
from app.domain.map_display import MAP_LAYER_CATEGORIES
from app.domain.map_display import BICYCLE_RESTRICTION_LAYER_ID
from app.domain.road_classes import EMPTY_ROAD_CLASSES, AvoidanceClassification, AvoidanceOverride, RoadClassGroup
from tests.road_class_fixture import classification, fact_is, map_layer, road_classes
from tests.tuning_fixture import TUNED


def test_layers_are_published_and_ordered() -> None:
    """公開していない分け方の層は配らず、層は画面の群の並び→層の並びの順、区分は並びの順に出る（表の鍵の順・群の鍵の綴りの順に
    依らない）。"""
    first, second = (category.key for category in MAP_LAYER_CATEGORIES[:2])
    kinds = classification({"b": [], "a": []})
    catalog = road_class_catalog(
        road_classes(
            {"late": kinds, "early": kinds, "other": kinds, "draft": kinds.model_copy(update={"is_published": False})},
            map_layers={
                "late": map_layer(2).model_copy(update={"group_key": first}),
                "early": map_layer(1).model_copy(update={"group_key": first}),
                "other": map_layer(0).model_copy(update={"group_key": second}),
                "draft": map_layer(0).model_copy(update={"group_key": first}),
            },
        ), TUNED)
    assert [(layer.id, [c.key for c in layer.classes]) for layer in catalog.map_layers] == [
        ("early", ["b", "a"]),
        ("late", ["b", "a"]),
        ("other", ["b", "a"]),
    ]


def test_classes_are_ordered_and_named_by_their_groups() -> None:
    """区分は小見出しの無いものが先で、続いて小見出しの並び→その中の区分の並びに出る（区分の並びの数だけで並べない）。凡例の区分と
    道路タブの行は、同じ並びで小見出しの名前を持つ。"""
    kinds = classification({"loose": [], "late_a": [], "early_a": [], "early_b": []})
    groups = {"late": RoadClassGroup(label="後の小見出し", sort_order=2), "early": RoadClassGroup(label="先の小見出し", sort_order=1)}
    in_group = {"late_a": "late", "early_a": "early", "early_b": "early"}
    grouped = kinds.model_copy(update={
        "groups": groups,
        "classes": {
            key: road_class.model_copy(update={"group_key": in_group.get(key)}) for key, road_class in kinds.classes.items()
        },
    })
    catalog = road_class_catalog(
        road_classes(
            {"k": grouped},
            map_layers={"k": map_layer()},
            avoidance_classifications={"k": AvoidanceClassification(overrides={})},
        ), TUNED)
    expected = [("loose", None), ("early_a", "先の小見出し"), ("early_b", "先の小見出し"), ("late_a", "後の小見出し")]
    (layer,) = catalog.map_layers
    assert [(c.key, c.group) for c in layer.classes] == expected
    assert [(row.class_key, row.group) for row in catalog.avoidance.rows if row.section == "k"] == expected


def test_class_description_is_the_meaning_without_its_conditions() -> None:
    """凡例の区分と除外の行の説明は意味の文だけで、条件（どのタグの道か）を含めない（条件は管理の経路でだけ見せる）。"""
    kinds = classification({"a": [fact_is("cat_a", "x")]})
    meant = kinds.classes["a"].model_copy(update={"description": "意味の文"})
    catalog = road_class_catalog(
        road_classes(
            {"k": kinds.model_copy(update={"classes": {"a": meant}})},
            map_layers={"k": map_layer()},
            avoidance_classifications={"k": AvoidanceClassification(overrides={})},
        ), TUNED)
    (layer,) = catalog.map_layers
    (row,) = [row for row in catalog.avoidance.rows if row.section == "k"]
    assert (layer.classes[0].description, row.description) == ("意味の文", "意味の文")


def test_avoidance_rows_are_grouped_under_their_map_layers() -> None:
    """除外の行は分け方ごとの見出し（名前は分け方の名前）にまとまり、見出しは層の並び、行は区分の並びに出る。上書きの無い区分は
    「通る」で出し、選べない区分・公開していない分け方・地図の層でない分け方・行の無い見出しは出さない。"""
    kinds = classification({"plain": [], "avoided": [], "hidden": []})
    catalog = road_class_catalog(
        road_classes(
            {
                "x": kinds.model_copy(update={"label": "分け方X"}),
                "y": kinds.model_copy(update={"label": "分け方Y"}),
                "closed": kinds,
                "draft": kinds.model_copy(update={"is_published": False}),
                "unmapped": kinds,
            },
            map_layers={"x": map_layer(2), "y": map_layer(1), "closed": map_layer(3), "draft": map_layer(0)},
            avoidance_classifications={
                "x": AvoidanceClassification(
                    overrides={
                        "avoided": AvoidanceOverride(default_level="avoid", selectable=True),
                        "hidden": AvoidanceOverride(default_level=None, selectable=False),
                    },
                ),
                "y": AvoidanceClassification(overrides={}),
                "closed": AvoidanceClassification(
                    overrides={key: AvoidanceOverride(default_level=None, selectable=False) for key in kinds.classes},
                ),
                "draft": AvoidanceClassification(overrides={}),
                "unmapped": AvoidanceClassification(overrides={}),
            },
        ), TUNED)
    sections = catalog.avoidance.sections
    assert [(section.key, section.label) for section in sections[1:]] == [("y", "分け方Y"), ("x", "分け方X")]
    assert [(row.key, row.heading, row.default) for row in catalog.avoidance.rows
            if row.heading != BICYCLE_RESTRICTION_LAYER_ID] == [
        ("y.plain", "y", "pass"),
        ("y.avoided", "y", "pass"),
        ("y.hidden", "y", "pass"),
        ("x.plain", "x", "pass"),
        ("x.avoided", "x", "avoid"),
    ]


def test_levels_are_ordered_by_the_calibrated_multipliers_and_named_by_their_key():
    """段の並びは区間の所要時間に掛ける倍率の順で、名前は段の鍵ごとに決まる（取り違えると、道路タブが好む道を避けると読ませる）。
    強さの順位は探索が効かせる段と同じ順（違うと、2つ以上の行に当たる道を地図が効いていない段で塗る）。"""
    catalog = road_class_catalog(EMPTY_ROAD_CLASSES, TUNED)

    assert [(level.key, level.name, level.strength) for level in catalog.avoidance.levels] == [
        ("prefer", "好む", 2), ("slight_prefer", "少し好む", 1), ("pass", "通る", 0),
        ("slight_avoid", "少し避ける", 3), ("avoid", "なるべく避ける", 4), ("exclude", "通らない", 5),
    ]


def test_legal_rows_lead_under_the_bicycle_restriction_heading() -> None:
    """法の決まりの行は、管理DBの分け方の行より先に、地図の層「自転車の通行規制」と同じ見出しに並ぶ。通行禁止の行は路面タイルが焼く
    プロパティと名前で道を指す（食い違うと、通行禁止の道を地図が塗らない）。法の決まりは直してはいけないので、交通規制の種類に
    当たる行も、選べない「通らない」の行になる。"""
    catalog = road_class_catalog(
        road_classes(
            {"k": classification({"a": []})},
            map_layers={"k": map_layer()},
            avoidance_classifications={"k": AvoidanceClassification(overrides={})},
        ), TUNED)
    rows = catalog.avoidance.rows
    prohibited = [row for row in rows if row.section == HARD_FILTER_PROPERTY]
    assert {(row.class_key, row.default, row.selectable) for row in prohibited} == {
        (name, "exclude", False) for name in [*PROHIBITED_RULES, *DIRECTED_PROHIBITED_RULES]}
    assert [row.heading for row in rows] == [*([BICYCLE_RESTRICTION_LAYER_ID] * (len(rows) - 1)), "k"]
    assert [section.key for section in catalog.avoidance.sections] == [BICYCLE_RESTRICTION_LAYER_ID, "k"]


def test_classes_carry_whether_the_segment_popup_leaves_them_unsaid() -> None:
    """区間の小窓で言わない区分の印は、その分け方の区分にだけ付く（同じ鍵の区分が別の分け方にあっても付かない）。付け違えると、
    区間の小窓が区間の様子を伝える区分を黙って出さないか、前提の区分（舗装等）を出す。"""
    kinds = classification({"a": [], "b": []})
    catalog = road_class_catalog(
        road_classes(
            {"k": kinds, "other": kinds},
            map_layers={"k": map_layer(0), "other": map_layer(1)},
            assumed_classes={"k": ["a"]},
        ), TUNED)
    assert {layer.id: [(c.key, c.assumed) for c in layer.classes] for layer in catalog.map_layers} == {
        "k": [("a", True), ("b", False)],
        "other": [("a", False), ("b", False)],
    }
