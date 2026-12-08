"""交通規制の派生の段が、規制と条件の組（`traffic_regulations`・`traffic_regulation_slots`）を書く口。OSM と JARTIC の当て方が
同じ形で書く。"""

import asyncpg

from app.domain.traffic_regulation import SLOT_FIELDS


async def copy_regulations(conn: asyncpg.Connection, regulations: list[tuple[str, str, str, str]],
                           slots: list[tuple[object, ...]]) -> None:
    """規制（ID・種類・形・出どころ）と時間帯の組（ID・組の番号・`SLOT_FIELDS`）を書く。"""
    await conn.copy_records_to_table("traffic_regulations", records=regulations, columns=["regulation_id", "kind", "shape", "source"])
    await conn.copy_records_to_table("traffic_regulation_slots", records=slots, columns=["regulation_id", "slot", *SLOT_FIELDS])
