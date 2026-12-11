/**
 * `features/map/MapView/erroredTileRetry.ts`——取得に失敗したベクタタイルを、そのソースの中身が替わり始めたときに取り直させること。
 *
 * 落ちると、時刻の枠を替えても失敗したタイルが読み込み中のまま残り、その所だけ雨・風が描かれない。外したソースの記録を持ち越すと、
 * 同じ id で足し直したソースへ要らない取り直しが走る。
 */
import { Map as MapLibreMap, type VectorSourceSpecification } from "maplibre-gl";
import { describe, expect, it, vi } from "vitest";

import { mapOnScreen } from "@/testing/maplibre";

vi.mock("maplibre-gl", () => import("@/testing/maplibre"));

import { bindErroredTileRetry } from "./erroredTileRetry";

const SOURCE: VectorSourceSpecification = { type: "vector", tiles: ["https://tiles.example/{z}/{x}/{y}.pbf"] };
const TILE = { x: 1, y: 2, z: 3 };

function mapWithFailedTile() {
  const map = new MapLibreMap({ container: document.createElement("div"), style: "basemap", zoom: 14 });
  const screen = mapOnScreen();
  bindErroredTileRetry(map);
  map.addSource("rain", SOURCE);
  screen.emit("error", { sourceId: "rain", tile: { tileID: { canonical: TILE } } });
  return { map, screen };
}

describe("bindErroredTileRetry", () => {
  it("中身が替わり始めたソースの、失敗したタイルを取り直させる", () => {
    const { screen } = mapWithFailedTile();
    screen.emit("sourcedataloading", { sourceId: "rain" });
    expect(screen.refreshedTiles()).toEqual([{ sourceId: "rain", tiles: [TILE] }]);
  });

  it("ソースを外すと、その失敗の記録を捨てる（同じ id で足し直したソースを取り直させない）", () => {
    const { map, screen } = mapWithFailedTile();
    map.removeSource("rain");
    map.addSource("rain", SOURCE);
    screen.emit("sourcedataloading", { sourceId: "rain" });
    expect(screen.refreshedTiles()).toEqual([]);
  });
});
