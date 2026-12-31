/** scene を組み立てる道具のうち、どの家族でも同じ形になるもの。 */
import type { Feature, LineString, Point, Position } from "geojson";

import type { MapSceneSourceContent } from "./mapScene";
import type { SceneSourceEntry } from "./mapSceneGroups";
import { mapDisplay } from "@/types/generated/mapDisplay";

declare const sceneSourceBrand: unique symbol;

/** ソースの名前。**データの識別子**で、誰が描くかと独立している——同じタイルを別の
 * グループが名乗って共有できる（`composeScene`が1本へ畳む）。 */
export type SceneSourceId = string & { readonly [sceneSourceBrand]: "sceneSource" };

/** ソース名を作る唯一の口。**手で文字列を組み立てられないように型で縛る**——組み立てが
 * 散ると、レイヤーidとの対応が「たまたま合っている」状態になり、綴りを変えたときに
 * 片方だけが動く（動くので気づけない）。 */
export function sceneSourceId(name: string): SceneSourceId {
  return name as SceneSourceId;
}

/** レイヤーの id は**ソース名＋役割**から機械的に決める。1つのソースに何枚重ねても、
 * どのレイヤーがどのデータを描いているかが id から読める。 */
export function sceneLayerId(source: SceneSourceId, role: string): string {
  return `${source}-${role}`;
}

/** 大きさを、ズームで決まる倍率で伸縮させる式。`base`は定数でも値から決まる式でもよい。倍率の曲線（`stops`、
 * ズーム→倍率）は宣言（`mapDisplay`）が配る。 */
export function zoomScaleExpression(base: unknown, stops: readonly (readonly [number, number])[]): unknown {
  return [
    "interpolate",
    ["linear"],
    ["zoom"],
    ...stops.flatMap(([zoom, factor]) => [zoom, typeof base === "number" ? base * factor : ["*", base, factor]]),
  ];
}

/** 実行時に入れ替わる GeoJSON の中身。ソースを作り直さずに当て直す。
 *
 * タイルと同じく**中身が変わっていないときは当て直さない**（呼び出し側が前回の宣言と
 * 比べる）——`setData`はネットワークへ出ないが、渡したデータをワーカーへ送り直して
 * インデックスを作り直させる。 */
export function geojsonContent(data: unknown): MapSceneSourceContent {
  return {
    spec: { data },
    replace: (source) => {
      (source as { setData: (data: unknown) => void }).setData(data);
    },
  };
}

/** 実行時に入れ替わるタイルのURL。ソースを作り直さずに当て直す
 * （作り直すと、取得済みのタイルを捨てることになる）。**URLが変わっていないときは当て直さない**
 * ——同じURLで`setTiles`を呼んでも、タイルの再取得とPNGデコード・GPUへの転送をやり直す。 */
export function tilesContent(tiles: readonly string[]): MapSceneSourceContent {
  return {
    spec: { tiles: [...tiles] },
    replace: (source) => {
      (source as { setTiles: (tiles: string[]) => void }).setTiles([...tiles]);
    },
  };
}

/** 地物の並びを中身に持つ GeoJSON のソース。 */
export function geojsonSource(id: SceneSourceId, features: readonly Feature[]): SceneSourceEntry {
  return { id, spec: { type: "geojson" }, data: { type: "FeatureCollection", features: [...features] } };
}

/** [経度, 緯度] の並びを結ぶ線の地物。 */
export function lineFeature(
  path: readonly Position[],
  properties: Readonly<Record<string, unknown>> = {},
): Feature<LineString> {
  return { type: "Feature", geometry: { type: "LineString", coordinates: [...path] }, properties: { ...properties } };
}

/** [経度, 緯度] の1点の地物。 */
export function pointFeature(at: Position, properties: Readonly<Record<string, unknown>> = {}): Feature<Point> {
  return { type: "Feature", geometry: { type: "Point", coordinates: at }, properties: { ...properties } };
}

const RAIL = mapDisplay.avoidanceRail;

/** 利用者が好む・避けるにした道の区分を通ったルートの区間の両脇の線の塗り。1本の線を`line-gap-width`で割り、ルートの線の中心から
 * 左右へ`offsetPx`離れた2本にする。避けるは破線。 */
export function avoidanceRailPaint(color: string, dashed: boolean, offsetPx: number): Record<string, unknown> {
  return {
    "line-color": color,
    "line-width": RAIL.widthPx,
    "line-gap-width": 2 * offsetPx - RAIL.widthPx,
    ...(dashed ? { "line-dasharray": ["literal", [...RAIL.avoidedDash]] } : {}),
  };
}

/** 値がどれかに入るかの式。 */
export function valueInExpression(value: unknown, values: readonly unknown[]): unknown[] {
  return ["in", value, ["literal", [...values]]];
}

/** 値が無い線を破線にする式。`missing`が真の地物だけが破線で、偽なら実線のまま。**線種が運ぶのは操作の状態と
 * 値が無いことだけ**——分類は色が運ぶ。値が無いことはどの属性・軸でも同じ意味なので、線を重ねても混ざらない。 */
export function noDataDashExpression(missing: unknown): unknown[] {
  return ["case", missing, ["literal", [...mapDisplay.noDataDash]], ["literal", [1, 0]]];
}
