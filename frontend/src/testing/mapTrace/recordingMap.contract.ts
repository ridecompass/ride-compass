/**
 * 地図の代役（`recordingMap.ts`）と本物の `maplibre-gl` の `Map` へ同じ順に流す呼び出しと、そのあと地図に載っている
 * べきもの。代役は vitest（`recordingMap.test.ts`）で、本物は実ブラウザ（`e2e/recording-map.spec.ts`）で流す——本物は
 * WebGL を要し、テスト環境（happy-dom）では作れない。
 *
 * 呼び出しは scene が地図に使う口（`features/map/scene/applyMapScene.ts: MapSceneTarget`）に限る。e2e も読むので、
 * vitest を読み込まない。
 */

/** 地図の口を1つ呼ぶ。`source` があれば、そのソース（`getSource` の戻り値）の口を呼び、`onStyle` なら `Map.style` の口を呼ぶ。 */
export type MapStep = {
  readonly call: string;
  readonly args: readonly unknown[];
  readonly source?: string;
  readonly onStyle?: true;
};

/** 載っているレイヤー1枚（背面から前面の順）。`paint` は名指しした項目だけを読む。 */
type MapLayerReading = {
  readonly id: string;
  readonly visibility: string;
  readonly paint: Readonly<Record<string, unknown>>;
  readonly filter: unknown;
};

export type MapReading = {
  readonly layers: readonly MapLayerReading[];
  /** 名指ししたソースへ最後に流し込んだ GeoJSON。 */
  readonly sourceData: readonly { readonly source: string; readonly data: unknown }[];
};

export type MapContractCase = {
  readonly name: string;
  readonly steps: readonly MapStep[];
  readonly expected: MapReading;
};

const EMPTY = { type: "FeatureCollection", features: [] } as const;

function point(id: number) {
  return { type: "Feature", id, geometry: { type: "Point", coordinates: [139.7, 35.7] }, properties: {} } as const;
}

function circle(id: string, layout: Record<string, unknown> = {}) {
  return { id, type: "circle", source: "points", layout };
}

const ADD_POINTS: MapStep = { call: "addSource", args: ["points", { type: "geojson", data: EMPTY }] };

export const MAP_CONTRACT: readonly MapContractCase[] = [
  {
    name: "レイヤーは前に置く相手の直下へ入り、相手を名指ししなければ最前面に載り、名指しした相手が無ければ載らず、外したものは消える",
    steps: [
      ADD_POINTS,
      { call: "addLayer", args: [circle("a")] },
      { call: "addLayer", args: [circle("b")] },
      { call: "addLayer", args: [circle("c"), "a"] },
      { call: "addLayer", args: [circle("d")] },
      { call: "addLayer", args: [circle("e"), "missing"] },
      { call: "removeLayer", args: ["b"] },
    ],
    expected: {
      layers: [
        { id: "c", visibility: "visible", paint: {}, filter: undefined },
        { id: "a", visibility: "visible", paint: {}, filter: undefined },
        { id: "d", visibility: "visible", paint: {}, filter: undefined },
      ],
      sourceData: [],
    },
  },
  {
    name: "作るときの見え方の宣言が残り、あとから見え方・塗り・絞り込みを変えられる",
    steps: [
      ADD_POINTS,
      { call: "addLayer", args: [circle("hidden", { visibility: "none" })] },
      { call: "addLayer", args: [circle("shown")] },
      { call: "setLayoutProperty", args: ["shown", "visibility", "none"] },
      { call: "setLayoutProperty", args: ["hidden", "visibility", "visible"] },
      { call: "setPaintProperty", args: ["hidden", "circle-radius", 4] },
      { call: "setFilter", args: ["hidden", ["==", ["get", "kind"], "a"]] },
    ],
    expected: {
      layers: [
        { id: "hidden", visibility: "visible", paint: { "circle-radius": 4 }, filter: ["==", ["get", "kind"], "a"] },
        { id: "shown", visibility: "none", paint: {}, filter: undefined },
      ],
      sourceData: [],
    },
  },
  {
    name: "塗り・絞り込みに null を渡すと、その指定が外れる",
    steps: [
      ADD_POINTS,
      {
        call: "addLayer",
        args: [{ ...circle("a"), paint: { "circle-radius": 4 }, filter: ["==", ["get", "kind"], "a"] }],
      },
      { call: "setPaintProperty", args: ["a", "circle-radius", null] },
      { call: "setFilter", args: ["a", null] },
    ],
    expected: {
      layers: [{ id: "a", visibility: "visible", paint: { "circle-radius": undefined }, filter: undefined }],
      sourceData: [],
    },
  },
  {
    name: "検査を外して Map.style へ足したソースとレイヤーも、Map へ足したものと同じに載る",
    steps: [
      { ...ADD_POINTS, onStyle: true, args: [...ADD_POINTS.args, { validate: false }] },
      { call: "addLayer", onStyle: true, args: [circle("a"), undefined, { validate: false }] },
      { call: "addLayer", onStyle: true, args: [circle("b"), "a", { validate: false }] },
      { call: "_update", args: [true] },
      { call: "setData", source: "points", args: [{ ...EMPTY, features: [point(1)] }] },
    ],
    expected: {
      layers: [
        { id: "b", visibility: "visible", paint: {}, filter: undefined },
        { id: "a", visibility: "visible", paint: {}, filter: undefined },
      ],
      sourceData: [{ source: "points", data: { ...EMPTY, features: [point(1)] } }],
    },
  },
  {
    name: "ソースへ流し込んだ GeoJSON が、最後に流し込んだものになる",
    steps: [
      ADD_POINTS,
      { call: "setData", source: "points", args: [{ ...EMPTY, features: [point(1)] }] },
      { call: "setData", source: "points", args: [{ ...EMPTY, features: [point(2)] }] },
    ],
    expected: {
      layers: [],
      sourceData: [{ source: "points", data: { ...EMPTY, features: [point(2)] } }],
    },
  },
];
