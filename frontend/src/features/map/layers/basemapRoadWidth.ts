import type { ExpressionSpecification, LayerSpecification } from "maplibre-gl";

import { mapDisplay } from "@/types/generated/mapDisplay";

/** 路面タイルの道の種別（OSMの`highway`の値）から、背景の地図（OpenMapTiles の形）がその道を描く層の道の種類（`class`）。
 * 背景の地図の決まり（https://openmaptiles.org/schema/#transportation）の写しで、背景の地図の語彙は画面が持つ（店・施設の対応と同じ）。 */
const BASEMAP_CLASS_OF_HIGHWAY: Readonly<Record<string, string>> = {
  motorway: "motorway",
  motorway_link: "motorway",
  trunk: "trunk",
  trunk_link: "trunk",
  primary: "primary",
  primary_link: "primary",
  secondary: "secondary",
  secondary_link: "secondary",
  tertiary: "tertiary",
  tertiary_link: "tertiary",
  residential: "minor",
  unclassified: "minor",
  living_street: "minor",
  service: "service",
  track: "track",
  cycleway: "path",
  footway: "path",
  path: "path",
  pedestrian: "path",
};
/** 種別の分からない道（値の無い道）は、細い道の太さで描く。 */
const FALLBACK_CLASS = "minor";

/** 基礎地図のベクタタイルが道路網を収めている層（`source-layer`。OpenMapTilesスキーマの語彙で、配色や見せ方を変えても名前は変わらない）。 */
export const ROAD_NETWORK_SOURCE_LAYER = "transportation";
/** 橋・トンネルでない道の線の層（縁取りがあれば縁取り。縁取りが道の外側の太さ）。橋・トンネルの層も同じ太さで描く。 */
const ROAD_LINE_LAYER_ID = /^road_/;

export type Stops = { readonly base: number; readonly stops: readonly (readonly [number, number])[] };

/** 背景の地図の線の太さの式（ズームの指数の補間）を、底と区切りに読む。ほかの形は読めないので投げる（背景の地図の書き方が変わった
 * ことを、太さを黙って変えずに知らせる）。 */
function stopsOf(layerId: string, width: unknown): Stops {
  if (
    Array.isArray(width) &&
    width[0] === "interpolate" &&
    Array.isArray(width[1]) &&
    width[1][0] === "exponential" &&
    typeof width[1][1] === "number" &&
    Array.isArray(width[2]) &&
    width[2][0] === "zoom"
  ) {
    const flat = width.slice(3) as number[];
    const stops = Array.from(
      { length: flat.length / 2 },
      (_, index) => [flat[2 * index], flat[2 * index + 1]] as const,
    );
    return { base: width[1][1], stops };
  }
  throw new Error(`背景の地図の道の太さの式を読めない（${layerId}）: ${JSON.stringify(width)}`);
}

/** 背景の地図の道の種類`basemapClass`を描く層（縁取りがあれば縁取り。橋・トンネル・連絡路の層は除く）。 */
function widthLayerOf(layers: readonly LayerSpecification[], basemapClass: string): LayerSpecification {
  const candidates = layers.filter(
    (layer) =>
      layer.type === "line" &&
      "source-layer" in layer &&
      layer["source-layer"] === ROAD_NETWORK_SOURCE_LAYER &&
      ROAD_LINE_LAYER_ID.test(layer.id) &&
      !layer.id.includes("link") &&
      JSON.stringify(layer.filter ?? []).includes(`"${basemapClass}"`),
  );
  const found = candidates.find((layer) => layer.id.includes("casing")) ?? candidates[0];
  if (found === undefined) throw new Error(`背景の地図に道の種類「${basemapClass}」の線の層が無い`);
  return found;
}

/** 区切り`stops`の指数`base`の補間の、ズーム`zoom`の値（区切りの外は端の値。地図のライブラリの補間と同じ式）。式の評価器
 * （`@maplibre/maplibre-gl-style-spec`）は開発の依存にしか無く、画面に積むと地図のライブラリの中身と二重になるので自前で持つ。 */
export function valueAt({ base, stops }: Stops, zoom: number): number {
  const [first, last] = [stops[0], stops[stops.length - 1]];
  if (zoom <= first[0]) return first[1];
  if (zoom >= last[0]) return last[1];
  const upper = stops.findIndex(([z]) => z >= zoom);
  const [z0, v0] = stops[upper - 1];
  const [z1, v1] = stops[upper];
  const t = base === 1 ? (zoom - z0) / (z1 - z0) : (base ** (zoom - z0) - 1) / (base ** (z1 - z0) - 1);
  return v0 + (v1 - v0) * t;
}

/**
 * 背景の地図が道を描く太さ（縁取りを含む）を、路面タイルの道の種別で引く1つの式にする。道の種類ごとの層を分けずに1つの層で
 * 描くため（層の数が描く重さに効く）。背景の地図の太さの式はどれも同じ底の指数の補間なので、全部の区切りのズームで種類ごとの値を
 * 求めて並べた式は、元の式と同じ太さになる（同じ底の指数の補間は、区切りを足しても曲線が変わらない）。
 * `shape`は太さ（px）から式の値を作る（既定は太さそのもの。太さに幅を足す・半分にして脇へずらす量にする等）。
 */
export function basemapRoadWidthExpression(
  layers: readonly LayerSpecification[],
  shape: RoadWidthShape = (widthPx) => widthPx,
): ExpressionSpecification {
  const classes = [...new Set([...Object.values(BASEMAP_CLASS_OF_HIGHWAY), FALLBACK_CLASS])];
  const curves = new Map(
    classes.map((basemapClass) => {
      const layer = widthLayerOf(layers, basemapClass);
      return [basemapClass, stopsOf(layer.id, (layer.paint as Record<string, unknown> | undefined)?.["line-width"])];
    }),
  );
  const bases = new Set([...curves.values()].map((curve) => curve.base));
  if (bases.size !== 1) throw new Error(`背景の地図の道の太さの式の底がそろわない: ${[...bases].join(", ")}`);
  const [base] = bases;
  const zooms = [...new Set([...curves.values()].flatMap((curve) => curve.stops.map(([zoom]) => zoom)))].sort(
    (a, b) => a - b,
  );
  const highwayOf = ["get", mapDisplay.regulation.highwayProperty];
  const widthAt = (zoom: number) => {
    const valueOf = (basemapClass: string) => shape(valueAt(curves.get(basemapClass)!, zoom));
    const arms = Object.entries(BASEMAP_CLASS_OF_HIGHWAY).flatMap(([highway, basemapClass]) => [
      highway,
      valueOf(basemapClass),
    ]);
    return ["match", highwayOf, ...arms, valueOf(FALLBACK_CLASS)];
  };
  return [
    "interpolate",
    ["exponential", base],
    ["zoom"],
    ...zooms.flatMap((zoom) => [zoom, widthAt(zoom)]),
  ] as unknown as ExpressionSpecification;
}

/** 背景の地図が道を描く太さ（px）から、式の値（数か、`["literal", [...]]`の数の並び）を作る。ズームの補間の区切りごとに当てる。 */
export type RoadWidthShape = (widthPx: number) => unknown;

/** 背景の地図が道を描く太さの式（太さから値を作る`shape`を受ける）。 */
export type BasemapRoadWidth = (shape?: RoadWidthShape) => ExpressionSpecification;
