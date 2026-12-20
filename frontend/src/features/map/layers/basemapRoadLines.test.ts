// @vitest-environment node
/** 基礎地図の道の線の層をまとめても、描いた画素が変わらないこと（`basemapRoadLines.ts`）。配信元（OpenFreeMap の liberty）の
 * 道路網の層で、まとめる前と後の描き方を比べる。まとめた層を地図へ当てるのは`mapStyleOps.test.ts`が見る。
 *
 * 描いた画素が同じかを、地物がどの順に・どの値で描かれるかで比べる。地物ごとに引く値のうちズームでも変わるものは、MapLibreが
 * タイルのズームとその1つ上で求めて間を補間の形で結ぶ（`maplibre-gl/src/data/program_configuration.ts`の
 * `CompositeExpressionBinder`）ので、ここでも同じ形で求める。同じ層の中は`line-sort-key`の順（同じ値ならタイルの中の順）に描く。 */
import { createPropertyExpression, latest, type StylePropertySpecification } from "@maplibre/maplibre-gl-style-spec";
import type { LayerSpecification } from "maplibre-gl";
import { describe, expect, it } from "vitest";

import { LIBERTY_ROAD_LAYERS } from "@/testing/libertyRoadLayers";
import { matchesFilter } from "@/testing/mapExpressions";
import type { StyleLayer } from "@/testing/mapTrace/recordingMap";

import { mergeRoadLines } from "./basemapRoadLines";

const PAINT = ["line-color", "line-width", "line-opacity", "line-blur", "line-gap-width", "line-offset"] as const;
const LAYOUT = ["line-cap", "line-join"] as const;
// OpenMapTilesのスキーマの道の種類と、libertyの絞りが名指す種類。
const CLASSES = [
  "motorway",
  "trunk",
  "primary",
  "secondary",
  "tertiary",
  "minor",
  "service",
  "track",
  "path",
  "pedestrian",
  "rail",
  "transit",
  "link",
  "street",
];
const FEATURES = CLASSES.flatMap((name) =>
  [undefined, "bridge", "tunnel"].flatMap((brunnel) =>
    [0, 1].map((ramp) => ({ class: name, ramp, ...(brunnel === undefined ? {} : { brunnel }) })),
  ),
);

function valueOf(part: "paint_line" | "layout_line", name: string, raw: unknown, properties: object, zoom: number) {
  const spec = (latest[part] as unknown as Record<string, StylePropertySpecification>)[name];
  const parsed = createPropertyExpression(raw ?? spec.default, name, spec);
  if (parsed.result !== "success") throw new Error(`${name}: ${JSON.stringify(parsed.value)}`);
  const expression = parsed.value;
  const at = (z: number) => expression.evaluate({ zoom: z } as never, { type: 2, properties } as never) as unknown;
  if (part === "layout_line") return at(Math.floor(zoom));
  if (expression.kind !== "composite") return at(zoom);
  const tileZoom = Math.floor(zoom);
  const t = Math.min(1, Math.max(0, expression.interpolationFactor(zoom, tileZoom, tileZoom + 1)));
  const [low, high] = [at(tileZoom), at(tileZoom + 1)];
  return typeof low === "number" ? low + ((high as number) - low) * t : low;
}

/** 道路網の層`layers`が、ズーム`zoom`で地物を描く順と値（小数9桁へ丸める）。描く層のidは比べない。 */
function drawn(layers: readonly StyleLayer[], zoom: number): string[] {
  return layers
    .filter((layer) => layer.type === "line" && zoom >= (layer.minzoom ?? 0) && zoom < (layer.maxzoom ?? 24))
    .flatMap((layer, layerIndex) =>
      FEATURES.filter((properties) => matchesFilter(layer.filter, properties)).map((properties) => ({
        key: [
          layerIndex,
          layer.layout?.["line-sort-key"] === undefined
            ? 0
            : (valueOf("layout_line", "line-sort-key", layer.layout["line-sort-key"], properties, zoom) as number),
        ],
        draw: JSON.stringify(
          {
            properties,
            dash: layer.paint?.["line-dasharray"],
            ...Object.fromEntries(
              PAINT.map((name) => [name, valueOf("paint_line", name, layer.paint?.[name], properties, zoom)]),
            ),
            ...Object.fromEntries(
              LAYOUT.map((name) => [name, valueOf("layout_line", name, layer.layout?.[name], properties, zoom)]),
            ),
          },
          (_, value) => (typeof value === "number" ? Number(value.toFixed(9)) : value),
        ),
      })),
    )
    .sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1])
    .map(({ draw }) => draw);
}

/** `layers`の、まとめた層の元の層を、まとめた層に置き換えたもの。 */
function merged(layers: readonly StyleLayer[]): StyleLayer[] {
  let result = [...layers];
  for (const { layer, members } of mergeRoadLines(layers as unknown as LayerSpecification[])) {
    const at = result.findIndex((each) => each.id === members[0]);
    result = [...result.slice(0, at), layer as unknown as StyleLayer, ...result.slice(at + members.length)];
  }
  return result;
}

describe("基礎地図の道の線をまとめる", () => {
  it("まとめても、どの道もどのズームでも、同じ順に同じ色・太さ・濃さ・線の端と角の形で描く", () => {
    const after = merged(LIBERTY_ROAD_LAYERS);
    expect(after.length).toBeLessThan(LIBERTY_ROAD_LAYERS.length);

    for (const zoom of [12, 12.4, 13, 13.6, 14.5, 15, 15.7, 16.2, 17, 18.9]) {
      expect(drawn(after, zoom), `z${zoom}`).toEqual(drawn(LIBERTY_ROAD_LAYERS, zoom));
    }
  });

  it("同じ道を2つの層が描くなら（道の種類が重なるなら）、まとめずに2度描く", () => {
    const motorway = (id: string, filter: unknown): StyleLayer => ({
      id,
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      filter,
      paint: { "line-color": "#fc8", "line-width": 2 },
    });
    const layers = [
      motorway("motorway", ["==", ["get", "class"], "motorway"]),
      motorway("motorway_ramp", ["all", ["==", ["get", "class"], "motorway"], ["==", ["get", "ramp"], 1]]),
    ];

    expect(drawn(merged(layers), 15)).toEqual(drawn(layers, 15));
  });
});
