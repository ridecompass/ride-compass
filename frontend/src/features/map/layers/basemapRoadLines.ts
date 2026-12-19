/** 基礎地図の道の線の層を、描いた画素を変えずに少ない層へまとめる。MapLibreは層ごと・タイルごとに描く手間がかかるので、
 * 描き方が同じで絞り込みだけが違う層が分かれているほど地図を1回描くのが重くなる。 */
import type { ExpressionSpecification, FilterSpecification, LayerSpecification } from "maplibre-gl";

import { valueAt } from "@/features/map/layers/basemapRoadWidth";

/** 基礎地図のベクタタイルが道路網を収めているレイヤー名（OpenMapTilesスキーマ）。 */
const ROAD_NETWORK_SOURCE_LAYER = "transportation";

/** 層ごとに値が違っても、地物ごとに値を引く式にして1つの層へまとめられる属性と、書かれていないときの値（MapLibreのスタイルの
 * 決まりの既定値）。ほかの属性は、まとめる層どうしで同じ値のときだけまとめる。 */
const PER_FEATURE_DEFAULTS = {
  paint: {
    "line-color": "#000000",
    "line-width": 1,
    "line-opacity": 1,
    "line-blur": 0,
    "line-gap-width": 0,
    "line-offset": 0,
  },
  layout: { "line-cap": "butt", "line-join": "miter" },
} as const;

type Part = keyof typeof PER_FEATURE_DEFAULTS;
type Constant = string | number;

/** 属性の値。ズームで変わる値は、指数の補間の底（線形は1）とズームの区切りと値に読む。 */
type Value =
  | { readonly kind: "constant"; readonly value: Constant }
  | {
      readonly kind: "zoom";
      readonly base: number;
      readonly stops: readonly (readonly [number, Constant])[];
    };

/** まとめられる道の線の層。`classes`は絞りが名指す道の種類（`class`）。 */
interface RoadLine {
  readonly layer: LayerSpecification & { type: "line" };
  readonly classes: readonly string[];
  readonly values: Readonly<Record<Part, Readonly<Record<string, Value>>>>;
  /** 地物ごとに引けない属性と、層の見える縮尺・データの出どころ（まとめる層どうしで同じでなければならないもの）。 */
  readonly shared: string;
}

/** まとめた層と、それに置き換わる配信元の層のid（並びのまま）。 */
export interface MergedRoadLines {
  readonly layer: LayerSpecification;
  readonly members: readonly string[];
}

/** 絞りが名指す道の種類（`["==", ["get", "class"], 値]`か`["match", ["get", "class"], 値, true, false]`を、そのままか
 * `all`の項に持つもの）。名指していなければundefined。 */
function classesOf(filter: unknown): readonly string[] | undefined {
  const terms = Array.isArray(filter) && filter[0] === "all" ? filter.slice(1) : [filter];
  for (const term of terms) {
    if (!Array.isArray(term) || JSON.stringify(term[1]) !== JSON.stringify(["get", "class"])) continue;
    if (term[0] === "==" && typeof term[2] === "string") return [term[2]];
    if (term[0] === "match" && term.length === 5 && term[3] === true && term[4] === false)
      return Array.isArray(term[2]) ? term[2] : [term[2]];
  }
  return undefined;
}

function isConstant(value: unknown): value is Constant {
  return typeof value === "string" || typeof value === "number";
}

/** 属性の値を読む。まとめても同じに描ける形でなければundefined。
 *
 * ズームで変わる値は、区切りが整数のズームだけのものに限る。MapLibreは、地物ごとに引く値のうちズームでも変わるものを、タイルの
 * ズームとその1つ上の整数のズームでだけ求め、間を値の補間の形で結ぶ。区切りが整数のズームだけなら、その結び方は元の層がズームごとに
 * 求める値と同じになるが、半端なズーム（13.5等）に区切りがあると、その前後の1ズームの間で線の太さ・濃さが変わる。 */
function readValue(raw: unknown): Value | undefined {
  if (isConstant(raw)) return { kind: "constant", value: raw };
  if (!Array.isArray(raw) || raw[0] !== "interpolate" || JSON.stringify(raw[2]) !== JSON.stringify(["zoom"]))
    return undefined;
  const [kind, exponent] = Array.isArray(raw[1]) ? raw[1] : [];
  const base = kind === "linear" ? 1 : kind === "exponential" && typeof exponent === "number" ? exponent : undefined;
  if (base === undefined) return undefined;
  const flat = raw.slice(3);
  const stops = Array.from({ length: flat.length / 2 }, (_, index) => [flat[2 * index], flat[2 * index + 1]] as const);
  if (stops.some(([zoom, value]) => !Number.isInteger(zoom) || !isConstant(value))) return undefined;
  return { kind: "zoom", base, stops: stops as [number, Constant][] };
}

function readRoadLine(layer: LayerSpecification): RoadLine | undefined {
  if (layer.type !== "line" || layer["source-layer"] !== ROAD_NETWORK_SOURCE_LAYER) return undefined;
  const classes = classesOf(layer.filter);
  if (classes === undefined || layer.layout?.["line-sort-key"] !== undefined) return undefined;
  const values = {} as Record<Part, Record<string, Value>>;
  const sharedParts: Record<Part, Record<string, unknown>> = { paint: {}, layout: {} };
  for (const part of ["paint", "layout"] as const) {
    values[part] = {};
    const written: Record<string, unknown> = { ...layer[part] };
    for (const [name, fallback] of Object.entries(PER_FEATURE_DEFAULTS[part])) {
      const value = readValue(written[name] ?? fallback);
      if (value === undefined) return undefined;
      values[part][name] = value;
      delete written[name];
    }
    sharedParts[part] = written;
  }
  const { source, minzoom, maxzoom } = layer;
  return {
    layer,
    classes,
    values,
    shared: JSON.stringify([source, minzoom, maxzoom, sharedParts.paint, sharedParts.layout]),
  };
}

/** 値`value`の、整数のズーム`zoom`での値。区切りの外は端の値。求められなければ（色の区切りの間）undefined。 */
function valueAtZoom(value: Value, zoom: number): Constant | undefined {
  if (value.kind === "constant") return value.value;
  const { base, stops } = value;
  if (stops.every(([, each]) => typeof each === "number"))
    return valueAt({ base, stops: stops as (readonly [number, number])[] }, zoom);
  if (zoom <= stops[0][0]) return stops[0][1];
  if (zoom >= stops[stops.length - 1][0]) return stops[stops.length - 1][1];
  return stops.find(([stop]) => stop === zoom)?.[1];
}

/** 道の種類で、まとめる層ごとの値を引く式。 */
function byClass(lines: readonly RoadLine[], values: readonly Constant[]): ExpressionSpecification {
  return [
    "match",
    ["get", "class"],
    ...lines.flatMap((line, index) => [[...line.classes], values[index]]),
    values[values.length - 1],
  ] as unknown as ExpressionSpecification;
}

/** 属性`name`の、まとめた層の値。まとめられなければundefined。 */
function mergedValue(lines: readonly RoadLine[], part: Part, name: string): unknown {
  const values = lines.map((line) => line.values[part][name]);
  const zoomed = values.filter((value) => value.kind === "zoom");
  if (zoomed.length === 0) {
    const constants = values.map((value) => (value as { value: Constant }).value);
    return constants.every((value) => value === constants[0]) ? constants[0] : byClass(lines, constants);
  }
  const { base } = zoomed[0];
  if (zoomed.some((value) => value.base !== base)) return undefined;
  const stops = [...new Set(zoomed.flatMap((value) => value.stops.map(([zoom]) => zoom)))].sort((a, b) => a - b);
  const output: unknown[] = ["interpolate", base === 1 ? ["linear"] : ["exponential", base], ["zoom"]];
  for (const zoom of stops) {
    const atZoom = values.map((value) => valueAtZoom(value, zoom));
    if (atZoom.some((value) => value === undefined)) return undefined;
    output.push(zoom, byClass(lines, atZoom as Constant[]));
  }
  return output;
}

/** `lines`を1つの層にまとめたもの。まとめられなければundefined。同じ層の中では、`line-sort-key`で元の層の並びのまま描く。 */
function mergeLines(lines: readonly RoadLine[]): LayerSpecification | undefined {
  const [first] = lines;
  const merged = {
    ...first.layer,
    id: lines.map((line) => line.layer.id).join("+"),
    filter: ["any", ...lines.map((line) => line.layer.filter)] as FilterSpecification,
    paint: { ...first.layer.paint },
    layout: { ...first.layer.layout },
  } as Record<string, unknown> & { paint: Record<string, unknown>; layout: Record<string, unknown> };
  for (const part of ["paint", "layout"] as const) {
    for (const name of Object.keys(PER_FEATURE_DEFAULTS[part])) {
      const value = mergedValue(lines, part, name);
      if (value === undefined) return undefined;
      merged[part][name] = value;
    }
  }
  merged.layout["line-sort-key"] = byClass(
    lines,
    lines.map((_, index) => index),
  );
  return merged as unknown as LayerSpecification;
}

/** 基礎地図の層`layers`のうち、並びが続く道の線の層を、描いた画素を変えずにまとめられる分だけまとめる（まとめた層だけを返す）。
 *
 * まとめるのは、道の種類（`class`）を名指す絞りを持ち、種類が互いに重ならない層だけ——重なると、別々の層なら2度描かれる道が
 * 1度になる。線の描き方（破線等）・見える縮尺が違う層や、ズームで変わる値の補間の形が違う層はまとめない。 */
export function mergeRoadLines(layers: readonly LayerSpecification[]): MergedRoadLines[] {
  const result: MergedRoadLines[] = [];
  let run: RoadLine[] = [];
  let runLayer: LayerSpecification | undefined;
  const flush = () => {
    if (run.length > 1 && runLayer !== undefined)
      result.push({ layer: runLayer, members: run.map((line) => line.layer.id) });
    run = [];
    runLayer = undefined;
  };
  for (const layer of layers) {
    const line = readRoadLine(layer);
    if (line === undefined) {
      flush();
      continue;
    }
    const joinable =
      run.length > 0 &&
      run[0].shared === line.shared &&
      run.every((member) => member.classes.every((name) => !line.classes.includes(name)));
    const extended = joinable ? mergeLines([...run, line]) : undefined;
    if (extended !== undefined) {
      run.push(line);
      runLayer = extended;
      continue;
    }
    flush();
    run = [line];
  }
  flush();
  return result;
}
