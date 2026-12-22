import {
  Color,
  createPropertyExpression,
  latest,
  type StylePropertySpecification,
} from "@maplibre/maplibre-gl-style-spec";
import type { Map as MapLibreMap } from "maplibre-gl";
import { describe, expect, it, vi } from "vitest";

import { mapOnScreen } from "@/testing/maplibre";
import { LIBERTY_POI_LAYERS } from "@/testing/libertyPoiLayers";
import { LIBERTY_ROAD_LAYERS } from "@/testing/libertyRoadLayers";
import { matchesFilter } from "@/testing/mapExpressions";
import type { StyleLayer } from "@/testing/mapTrace/recordingMap";
import { mapDisplay } from "@/types/generated/mapDisplay";
import palette from "@/types/generated/palette.json";

vi.mock("maplibre-gl", () => import("@/testing/maplibre"));

import { createBaseMap } from "@/components/BaseMap/baseMap";

import {
  BASEMAP_STEPS_LAYER_ID,
  type BasemapPoiKinds,
  NO_BASEMAP_POI_KINDS,
  areaLayerAnchor,
  hideBasemapPois,
  prepareBasemap,
  reloadStyle,
  runWhenStyleReady,
  themeBasemap,
} from "./mapStyleOps";

/** スタイル`layers`を読み込んだ地図（undefined なら読み込み中）。 */
function drawMap(layers: readonly StyleLayer[] | undefined) {
  const map = createBaseMap({ container: document.createElement("div"), center: [139.7, 35.7], zoom: 14 });
  const screen = mapOnScreen();
  screen.loadStyle(layers);
  return { map, screen, order: () => screen.visibleLayerIds() };
}

// 基礎地図の並び: 土地の塗り → 道路網 → 道路より後ろに置かれた建物の面 → 地名
const BASEMAP: readonly StyleLayer[] = [
  { id: "background", type: "background" },
  { id: "park", type: "fill", "source-layer": "park" },
  { id: "road_minor", type: "line", "source-layer": "transportation" },
  { id: "road_major", type: "line", "source-layer": "transportation" },
  { id: "building", type: "fill", "source-layer": "building" },
  { id: "building-3d", type: "fill-extrusion", "source-layer": "building" },
  { id: "place_label", type: "symbol", "source-layer": "place" },
];

describe("面レイヤーの差し込み位置", () => {
  it("道路網を描き始める最初のレイヤーの下に面を入れ、道路より後ろの面（建物）はその手前へ動かす", () => {
    const { map, order } = drawMap(BASEMAP);
    prepareBasemap(map);
    expect(areaLayerAnchor(map)).toBe("road_minor");
    expect(order()).toEqual([
      "background",
      "park",
      "building",
      "building-3d",
      "road_minor",
      "road_major",
      "place_label",
    ]);
  });

  it("同じスタイルには1度だけ当て、スタイルを差し替えたら新しいスタイルへ当て直す", () => {
    const { map, screen } = drawMap(BASEMAP);
    prepareBasemap(map);

    const replaced: StyleLayer[] = [
      { id: "water", type: "fill", "source-layer": "water" },
      { id: "highway", type: "line", "source-layer": "transportation" },
    ];
    reloadStyle(map, "replaced", { onLoaded: () => prepareBasemap(map), onFailed: () => {} });
    screen.loadStyle(replaced);
    prepareBasemap(map);
    expect(areaLayerAnchor(map)).toBeUndefined();

    screen.emit("style.load");
    expect(areaLayerAnchor(map)).toBe("highway");
  });

  it("スタイルを読み込み中（読めない間）は決めず、読めるようになってから決める", () => {
    const { map, screen } = drawMap(undefined);
    prepareBasemap(map);
    expect(areaLayerAnchor(map)).toBeUndefined();
    screen.loadStyle(BASEMAP);
    prepareBasemap(map);
    expect(areaLayerAnchor(map)).toBe("road_minor");
  });

  it("道路網を持たないスタイルは差し込み先なし（面は最前面へ積まれる）", () => {
    const { map } = drawMap([{ id: "background", type: "background" }]);
    prepareBasemap(map);
    expect(areaLayerAnchor(map)).toBeUndefined();
  });

  it("記録した位置が今のスタイルから消えていれば使わない（無いidへ差し込むと例外になる）", () => {
    const { map, screen } = drawMap(BASEMAP);
    prepareBasemap(map);
    screen.loadStyle([{ id: "background", type: "background" }]);
    expect(areaLayerAnchor(map)).toBeUndefined();
  });
});

describe("基礎地図の細い道の縁取り", () => {
  it("細い道の縁取りだけを源泉の濃い灰で描き、太い道の縁取りと細い道の白い線は配信元の色のまま残す", () => {
    // libertyの道路網の層の一部。細い道は地上・橋・トンネルでそれぞれ別の縁取りの層を持つ。
    const minorCasings = [
      "road_minor_casing",
      "road_service_track_casing",
      "bridge_street_casing",
      "bridge_path_pedestrian_casing",
      "tunnel_street_casing",
    ];
    const { map, screen } = drawMap([
      ...minorCasings.map((id) => ({ id, type: "line", "source-layer": "transportation" })),
      { id: "road_secondary_tertiary_casing", type: "line", "source-layer": "transportation" },
      { id: "road_minor", type: "line", "source-layer": "transportation" },
    ]);

    prepareBasemap(map);

    for (const id of minorCasings) {
      expect(screen.layerPaint(id)?.["line-color"]).toBe(palette.semantic.basemap_minor_road_casing);
    }
    expect(screen.layerPaint("road_secondary_tertiary_casing")?.["line-color"]).toBeUndefined();
    expect(screen.layerPaint("road_minor")?.["line-color"]).toBeUndefined();
  });
});

describe("基礎地図の道の線", () => {
  // 描いた画素が変わらないことは basemapRoadLines.test.ts が見る。ここは手当てが地図の層を置き換えることを見る。
  it("並びが続き道の種類が重ならない層を、元の位置で1つの層に置き換え、細い道の縁取りの描き替えを保つ", () => {
    const { map, screen, order } = drawMap(LIBERTY_ROAD_LAYERS);

    prepareBasemap(map);

    expect(order().filter((id) => id.includes("+"))).toEqual([
      "tunnel_motorway_link_casing+tunnel_service_track_casing",
      "tunnel_secondary_tertiary_casing+tunnel_trunk_primary_casing",
      "tunnel_trunk_primary+tunnel_motorway",
      "road_secondary_tertiary_casing+road_trunk_primary_casing",
      "bridge_motorway_link_casing+bridge_service_track_casing+bridge_link_casing",
      "bridge_secondary_tertiary_casing+bridge_trunk_primary_casing+bridge_motorway_casing",
      "bridge_trunk_primary+bridge_motorway",
    ]);
    // まとめた層も含め、元の道の層はどれも1回ずつ残る（消えも重なりもしない）。
    const kept = order().flatMap((id) => id.split("+"));
    expect(LIBERTY_ROAD_LAYERS.filter(({ id }) => kept.filter((part) => part === id).length !== 1)).toEqual([]);
    const color = createPropertyExpression(
      screen.layerPaint("tunnel_motorway_link_casing+tunnel_service_track_casing")?.["line-color"],
      "line-color",
      latest.paint_line["line-color"] as unknown as StylePropertySpecification,
    );
    if (color.result !== "success") throw new Error(JSON.stringify(color.value));
    const at = (properties: object) => color.value.evaluate({ zoom: 15 } as never, { type: 2, properties } as never);
    expect(at({ class: "service" })).toEqual(Color.parse(palette.semantic.basemap_minor_road_casing));
    expect(at({ class: "motorway" })).not.toEqual(Color.parse(palette.semantic.basemap_minor_road_casing));
  });
});

describe("基礎地図の階段", () => {
  // 背景の地図は階段をふつうの歩道と同じ白い破線で描くので、ルートに使う階段が歩道と見分けられない。
  const STEPS = { class: "path", subclass: "steps", brunnel: "none" };
  const FOOTWAY = { class: "path", subclass: "footway", brunnel: "none" };
  const UNDERGROUND_STEPS = { ...STEPS, brunnel: "tunnel" };

  it("地上の歩く道の線の直後に、階段だけを歩行者用の道の層の階段の形で描き、地の明るさで色を替える", () => {
    const { map, screen, order } = drawMap(LIBERTY_ROAD_LAYERS);

    prepareBasemap(map);

    const layers = order();
    expect(layers[layers.indexOf("road_path_pedestrian") + 1]).toBe(BASEMAP_STEPS_LAYER_ID);
    const layer = map.getStyle().layers.find((entry) => entry.id === BASEMAP_STEPS_LAYER_ID)!;
    const filter = "filter" in layer ? layer.filter : undefined;
    expect([STEPS, FOOTWAY, UNDERGROUND_STEPS].map((properties) => matchesFilter(filter, properties, 2))).toEqual([
      true,
      false,
      false,
    ]);
    const { widthPx, dash } = mapDisplay.footpath.kinds.steps;
    expect(screen.layerPaint(BASEMAP_STEPS_LAYER_ID)).toMatchObject({
      "line-color": palette.semantic.footpath,
      "line-width": widthPx,
      "line-dasharray": dash,
    });

    themeBasemap(map, "dark");
    expect(screen.layerPaint(BASEMAP_STEPS_LAYER_ID)?.["line-color"]).toBe(palette.semantic_on_dark.footpath);
  });
});

describe("基礎地図の店・施設", () => {
  /** その地物（点）を描くレイヤーのid。 */
  function drawnBy(map: MapLibreMap, properties: Record<string, unknown>): string[] {
    return map
      .getStyle()
      .layers.flatMap((layer) =>
        "source-layer" in layer && layer["source-layer"] === "poi" && matchesFilter(layer.filter, properties, 1)
          ? [layer.id]
          : [],
      );
  }

  const RESTAURANT = { class: "restaurant", subclass: "restaurant" };
  const CONVENIENCE = { class: "shop", subclass: "convenience" };
  const HIDE = { class: ["restaurant"], subclass: ["convenience"] };

  it("名指した種類（束ねた種類か元のタグの値）だけを、どの順位でも描かない", () => {
    const { map } = drawMap(LIBERTY_POI_LAYERS);
    prepareBasemap(map);

    hideBasemapPois(map, HIDE);

    for (const rank of [3, 8, 25]) {
      expect(drawnBy(map, { ...RESTAURANT, rank })).toEqual([]);
      expect(drawnBy(map, { ...CONVENIENCE, rank })).toEqual([]);
    }
    expect(drawnBy(map, { class: "shop", subclass: "bakery", rank: 3 })).toEqual(["poi_r1"]);
    expect(drawnBy(map, { class: "rail", subclass: "station", rank: 25 })).toEqual(["poi_r20", "poi_transit"]);
  });

  it("種類を空にすると、配信元の絞りへ戻す", () => {
    const { map } = drawMap(LIBERTY_POI_LAYERS);
    prepareBasemap(map);
    const original = map.getStyle().layers;

    hideBasemapPois(map, HIDE);
    hideBasemapPois(map, NO_BASEMAP_POI_KINDS);

    expect(map.getStyle().layers).toEqual(original);
  });

  it("何度当てても絞りを重ねない", () => {
    const { map } = drawMap(LIBERTY_POI_LAYERS);
    prepareBasemap(map);
    hideBasemapPois(map, HIDE);
    const once = map.getStyle().layers;

    hideBasemapPois(map, { class: ["park"], subclass: [] });
    hideBasemapPois(map, HIDE);

    expect(map.getStyle().layers).toEqual(once);
  });

  it("スタイルを取り直す間に当てても、新しいスタイルが読み込まれてから、その配信元の絞りへ当て直す", () => {
    const { map, screen } = drawMap(LIBERTY_POI_LAYERS);
    const apply = (kinds: BasemapPoiKinds) => {
      prepareBasemap(map);
      hideBasemapPois(map, kinds);
    };
    apply(HIDE);
    const hidden = map.getStyle().layers;

    reloadStyle(map, "basemap", { onLoaded: () => apply(HIDE), onFailed: () => {} });
    apply(HIDE);
    screen.loadStyle(LIBERTY_POI_LAYERS);
    screen.emit("style.load");

    expect(drawnBy(map, { ...RESTAURANT, rank: 3 })).toEqual([]);
    apply(NO_BASEMAP_POI_KINDS);
    expect(drawnBy(map, { ...RESTAURANT, rank: 3 })).toEqual(["poi_r1"]);
    apply(HIDE);
    expect(map.getStyle().layers).toEqual(hidden);
  });
});

describe("runWhenStyleReady（スタイルが一度読めたら実行）", () => {
  it("初回の読み込みを待って実行し、以後は待たずにすぐ実行する", () => {
    const { map, screen } = drawMap(BASEMAP);
    const first = vi.fn();
    runWhenStyleReady(map, first);
    expect(first).not.toHaveBeenCalled();
    screen.emit("load");
    expect(first).toHaveBeenCalledTimes(1);

    const later = vi.fn();
    runWhenStyleReady(map, later);
    expect(later).toHaveBeenCalledTimes(1);
  });
});
