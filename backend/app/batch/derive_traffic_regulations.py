"""交通規制の派生の段。交通規制を、規制と条件の組（`traffic_regulations`・`traffic_regulation_slots`）にし、区間へ当てる
（`edge_traffic_regulations`）。規制は2つの出どころ（`domain/traffic_regulation.py: RegulationSource`）から作り、当て方は出どころごとの
モジュールが持つ——OSM の規制（ルートと所要時間が読む）は`batch/osm_regulation_hits.py`、JARTIC の配布の規制（地図の参考の層だけが読む）は
`batch/jartic_regulation_hits.py`。2つは同じ表へ書き、規制の id で分かれる。

規制がいつ・誰に効くかは畳まずに組のまま持ち、通る時刻に効くかは読む側が`domain/traffic_regulation.py: active_between`で
決める。
"""

import asyncpg

from app.batch import jartic_regulation_hits, osm_regulation_hits
from app.domain.tuning import REGULATION_BEARING_TOLERANCE_ID, require_tuning
from app.domain.traffic_regulation import REGULATION_SPECS


async def derive(conn: asyncpg.Connection, *, edge_share: float, match_radius_m: float, bearing_tolerance_deg: float) -> None:
    """OSM と JARTIC の規制を作り直す。JARTIC の規制は、探す半径`match_radius_m`・長さの割合`edge_share`・向きの差
    `bearing_tolerance_deg`で区間へ当てる。"""
    require_tuning({REGULATION_BEARING_TOLERANCE_ID: bearing_tolerance_deg}, 0 < bearing_tolerance_deg < 90,
                   "0より大きく90より小さい（90以上では線を横切る区間にも当たり、向きが決まらない）")
    async with conn.transaction():
        await conn.execute("TRUNCATE edge_traffic_regulations, traffic_regulation_slots, traffic_regulations, traffic_regulation_kinds")
        # 種類の表は宣言の全部の種類を書く（規制と当たりの表がこの行を外部キーで指す）。
        await conn.copy_records_to_table(
            "traffic_regulation_kinds", records=[(kind.value, spec.place.value, spec.directed) for kind, spec in REGULATION_SPECS.items()],
            columns=["kind", "place", "directed"])
        await osm_regulation_hits.write(conn)
        await jartic_regulation_hits.write(conn, edge_share=edge_share, match_radius_m=match_radius_m,
                                           bearing_tolerance_deg=bearing_tolerance_deg)
