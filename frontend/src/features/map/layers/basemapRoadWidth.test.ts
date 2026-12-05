// @vitest-environment node
/** 背景の地図が道を描く太さを、路面タイルの道の種別で引く1つの式にまとめること（`basemapRoadWidth.ts`）。まとめた式が、道の種類
 * ごとの元の式と同じ太さになるかを、MapLibreと同じ評価器で並べて見る。背景の地図の層は配信元（OpenFreeMap の liberty）の
 * 道の層の形を写した（2026-11-29 に取った様式の、道の縁取りの層の id・絞り・太さ）。 */
import type { LayerSpecification } from "maplibre-gl";
import { describe, expect, it } from "vitest";

import { evaluateExpressionAtZoom } from "@/testing/mapExpressions";
import { mapDisplay } from "@/types/generated/mapDisplay";

import { basemapRoadWidthExpression } from "./basemapRoadWidth";

const width = (...stops: number[]) => ["interpolate", ["exponential", 1.2], ["zoom"], ...stops];
const road = (id: string, classes: readonly string[], lineWidth: unknown): LayerSpecification =>
  ({
    id,
    type: "line",
    source: "openmaptiles",
    "source-layer": "transportation",
    filter: ["all", ["match", ["get", "class"], [...classes], true, false]],
    paint: { "line-width": lineWidth },
  }) as unknown as LayerSpecification;

const MOTORWAY = width(5, 0.4, 6, 0.7, 7, 1.75, 20, 22);
const SECONDARY = width(8, 1.5, 20, 17);
const MINOR = width(12, 0.5, 13, 1, 14, 4, 20, 20);
const PATH = width(14, 1, 20, 10);
const LAYERS = [
  road("road_motorway_casing", ["motorway"], MOTORWAY),
  // 連絡路の層は、同じ道の種類でも太さが違うので読まない。
  road("road_link_casing", ["motorway", "trunk", "primary", "secondary", "tertiary"], width(12, 1, 20, 15)),
  road("road_trunk_primary_casing", ["primary", "trunk"], MOTORWAY),
  road("road_secondary_tertiary_casing", ["secondary", "tertiary"], SECONDARY),
  road("road_minor_casing", ["minor"], MINOR),
  road("road_service_track_casing", ["service", "track"], width(15, 1, 16, 4, 20, 11)),
  road("road_path_pedestrian", ["path", "pedestrian"], PATH),
];
const HIGHWAY = mapDisplay.legalRestriction.highwayProperty;

describe("背景の地図の道の太さ", () => {
  it("路面タイルの道の種別ごとに、背景の地図がその種類の道を描く層の太さと、どのズームでも同じになる", () => {
    const merged = basemapRoadWidthExpression(LAYERS);
    const cases = [
      ["motorway_link", MOTORWAY],
      ["secondary", SECONDARY],
      ["residential", MINOR],
      ["cycleway", PATH],
      // 種別の分からない道は、細い道の太さ。
      [undefined, MINOR],
    ] as const;
    for (const [highway, original] of cases) {
      for (const zoom of [6.5, 10, 12.3, 13.7, 15, 17.5]) {
        const properties = highway === undefined ? {} : { [HIGHWAY]: highway };
        expect(evaluateExpressionAtZoom(merged, properties, zoom), `${highway} z${zoom}`).toBeCloseTo(
          evaluateExpressionAtZoom(original, {}, zoom) as number,
          6,
        );
      }
    }
  });

  it("太さから作る値を、どの道の太さにも当てる", () => {
    const zoom = 16;
    const properties = { [HIGHWAY]: "residential" };

    expect(
      evaluateExpressionAtZoom(
        basemapRoadWidthExpression(LAYERS, (widthPx) => widthPx + 3),
        properties,
        zoom,
      ),
    ).toBeCloseTo((evaluateExpressionAtZoom(MINOR, {}, zoom) as number) + 3, 6);
  });

  it("太さの式を読めない背景の地図は、太さを黙って変えずに投げる", () => {
    const changed = LAYERS.map((layer) =>
      layer.id === "road_minor_casing" ? road(layer.id, ["minor"], ["step", ["zoom"], 1, 14, 4]) : layer,
    );

    expect(() => basemapRoadWidthExpression(changed)).toThrow(/road_minor_casing/);
  });
});
