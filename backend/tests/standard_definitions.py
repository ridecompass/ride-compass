"""テストが置く宣言（費用の軸の定義・道の区分・ひな形）。本番は起動で表から読み、無ければ起動しない。"""
from app.domain.cost_axes import replace_cost_axes
from app.domain.road_classes import EMPTY_ROAD_CLASSES, replace_road_classes
from app.domain.route_profiles import EMPTY_ROUTE_PROFILES, replace_route_profiles
from tests.cost_axes_fixture import cost_axes


def place_standard_definitions() -> None:
    """体力の4軸だけの費用の軸の定義と、空の道の区分と、0件のひな形を置く。"""
    replace_cost_axes(cost_axes())
    replace_road_classes(EMPTY_ROAD_CLASSES)
    replace_route_profiles(EMPTY_ROUTE_PROFILES)
