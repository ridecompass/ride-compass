/** 道の線の層（画面の設定の`road_classes.map_layers`。分け方1つが層1つ）と、道路の色を避け方ごとにしている間に道の区分ごとの避け方を
 * 塗る線と、詳細を見ている道の強調。
 *
 * 道の層の値（区分の鍵か「データなし」）はbackendが決めて路面タイルに焼き（層のidのプロパティ。区分の外の道は持たない）、地図は
 * それを読んで塗るだけにする——ルートの区間の帯と同じ値になる。2つ以上の区分に当たる道（値が区分の組）は、今の避け方の段で
 * 一番強い区分の色・凡例の行で描く。凡例で隠した行は絞り込みで落とし、データなしの道は破線だけの線で描く（実線は落とす）。
 *
 * 道の層の線は**同じ路面タイルのソース**を共有する。レンズの線も同じソースを読むため、
 * ソースの宣言は合成（`composeScene`）が1本へ畳む。道の線は押せない——道は押した所に近い道を backend に問うて開く
 * （`features/map/MapView/mapTaps.ts: bindMapTaps`）ので、道の層を出していなくても押せる。強調は、その答えの線の形を
 * 自分のソースで描き、道のタイルを読まない。
 *
 * **同じ道へ複数の線を重ねると後から描いた方が隠す**ので、出ている本数から対称に
 * 横へ割り付ける（1本なら中央）。線の太さは意味を運ばず、線種が運ぶのは値が無いこと（データなし）だけ
 * ——1本の線へ2つの分類を載せると、色の意味がもう一方のON/OFFで入れ替わる。
 */
import type { FilterSpecification } from "maplibre-gl";

import { mapDisplay } from "@/types/generated/mapDisplay";
import palette from "@/types/generated/palette.json";

import { sceneSourceId, valueInExpression, type SceneSourceId } from "@/features/map/scene/sceneBuilders";
import { LEGEND_NO_DATA_KEY } from "@/lib/mapDisplay/mapColorLegend";
import { ROAD_OTHER_KEY, roadTrackRowsOf, type RoadTrackRow } from "@/lib/mapDisplay/roadTracks";
import { classKeysByStrength, type AvoidanceChoice } from "@/lib/roadAvoidance";
import { hasMemberExpression } from "@/lib/valueMembers";
import { ROAD_TILE_MAX_ZOOM, roadTileUrl } from "@/features/map/regionApi";
import type { BasemapRoadWidth } from "@/features/map/layers/basemapRoadWidth";
import type { RoadMapLayerView } from "@/types/route";

import { declareGroup, type SceneLayerEntry, type SceneSourceEntry } from "@/features/map/scene/mapSceneGroups";

const ROAD = mapDisplay.road;

/** 道の区分ごとの避け方を地図の道に塗る線の役割。 */
export const ROAD_AVOIDANCE_ROLE = "roadAvoidance";

/** 道の区間の線のタイル（名前`layer`）のソース。同じタイルを読む部品は、このソースを分け合う。 */
export function roadTileSourceId(layer: string): SceneSourceId {
  return sceneSourceId(`road-tiles-${layer}`);
}

/** 道の区間の線のタイル1つの配信先。 */
export type RoadTiles = {
  readonly urls: readonly string[];
  readonly sourceLayer: string;
  readonly minZoom: number;
  readonly maxZoom: number;
  /** そのタイルを読む層を出している間だけ、地図の出典の欄に出す出典。 */
  readonly attribution?: string;
};

/** 道の区間の線のタイル1つの宣言（生成物の`road_layers`の値）。 */
export type RoadTileDeclaration = {
  readonly source_layer: string;
  readonly min_zoom: number;
  /** 時刻で変わる交通規制で焼くか。焼く層だけが路面タイルのコマの印を読む。 */
  readonly timed: boolean;
  readonly attribution: string | null;
};

/** 道の区間の線のタイルの宣言ごとの配信先。路面タイルのコマの印`frame`は、時刻で変わる層のURLにだけ付ける
 * （読まない層へ付けると、コマが変わるたびに同じタイルを引き直す）。 */
export function roadTilesFrom<L extends string>(
  layers: Readonly<Record<L, RoadTileDeclaration>>,
  frame: string | null | undefined,
): Record<L, RoadTiles> {
  const tiles = Object.entries<RoadTileDeclaration>(layers).map(([name, layer]) => [
    name,
    {
      urls: [roadTileUrl(name, layer.timed ? frame : null)],
      sourceLayer: layer.source_layer,
      minZoom: layer.min_zoom,
      maxZoom: ROAD_TILE_MAX_ZOOM,
      ...(layer.attribution === null ? {} : { attribution: layer.attribution }),
    },
  ]);
  return Object.fromEntries(tiles) as Record<L, RoadTiles>;
}

/** 道の区間の線のタイルの宣言ごとの、地図のソースとsource-layer。 */
export function roadTileSources<L extends string>(
  layers: Readonly<Record<L, RoadTileDeclaration>>,
): Record<L, { readonly sourceId: SceneSourceId; readonly sourceLayer: string }> {
  const sources = Object.entries<RoadTileDeclaration>(layers).map(([name, layer]) => [
    name,
    { sourceId: roadTileSourceId(name), sourceLayer: layer.source_layer },
  ]);
  return Object.fromEntries(sources) as Record<L, { readonly sourceId: SceneSourceId; readonly sourceLayer: string }>;
}

/** 道の区間の線のタイル（名前`layer`）のソースの宣言。 */
export function roadTileSource(layer: string, tiles: RoadTiles): SceneSourceEntry {
  return {
    id: roadTileSourceId(layer),
    spec: {
      type: "vector",
      minzoom: tiles.minZoom,
      maxzoom: tiles.maxZoom,
      ...(tiles.attribution === undefined ? {} : { attribution: tiles.attribution }),
    },
    tiles: tiles.urls,
  };
}

/** 道の線の層が読む道の区間の線のタイル。 */
export const ROAD_LINE_TILE_LAYER = mapDisplay.axisLayers.road.dataSource;
export const ROAD_LINE_SOURCE_ID = roadTileSourceId(ROAD_LINE_TILE_LAYER);
const ROAD_INSPECTED_SOURCE_ID = sceneSourceId("road-inspected");
const INSPECTED_POINT_RADIUS_PX = 6;
const INSPECTED_POINT_STROKE_PX = 3;
const INSPECTED_POINT_HALO_PX = 1;
/** 押した所を囲む輪の、中心から輪の内側の縁までの半径（px。MapLibre の丸の縁は半径の外へ描く）。一番大きく描いた地点の印の外に、隙間を空けて回す。 */
const INSPECTED_RING_RADIUS_PX = mapDisplay.point.iconSizePx / 2 + 6;
/** 輪の縁を下から積む順の色と太さ（px）。MapLibre の丸の縁は1本なので、暗い細線・白い縁・選んだ道の色の線を、太い順に下へ敷いて重ねる。 */
const INSPECTED_RING_STROKES = [
  { part: "halo", color: palette.semantic.mark_halo, widthPx: 7 },
  { part: "edge", color: palette.semantic.mark_stroke, widthPx: 5.5 },
  { part: "line", color: palette.semantic.inspected, widthPx: 3 },
] as const;
/** 地点・点の小窓が指す印（丸と、それを囲む輪）の、中心から縁の外までの半径（px）。小窓はこの分だけ離して置く。 */
export const INSPECTED_POINT_EXTENT_PX = INSPECTED_RING_RADIUS_PX + INSPECTED_RING_STROKES[0].widthPx;

export type RoadLineState = {
  /** 道の線の層。**画面の設定が届くまでは空**。 */
  readonly layers: readonly RoadMapLayerView[];
  /** タイルの配信先。 */
  readonly tiles: RoadTiles;
  /** 層の鍵ごとの表示ON/OFF。 */
  readonly visible: Readonly<Record<string, boolean>>;
  /** 層の鍵ごとの、凡例で隠した行の鍵。 */
  readonly hiddenKeys: Readonly<Record<string, readonly string[]>>;
  /** 地図の道に塗る、道の区分ごとの避け方。 */
  readonly avoidance: AvoidanceChoice;
  /** 道路の色を避け方ごとにしているか。している間は、道の線の層を区分の色で描かない（避け方の色の線だけを描く）。 */
  readonly byAvoidance: boolean;
  /** 避け方を塗る行があるか（`avoidance`の`shown`の行が1つでもある）。ある間は、その行の道を避け方の色で塗る。 */
  readonly avoidanceShown: boolean;
  /** 詳細を見ている道の線の形か、地点・点の小窓が指す1点（経度, 緯度）。開いていなければ null。 */
  readonly inspectedShape: readonly (readonly [number, number])[] | null;
  /** 背景の地図が道を描く太さの式。背景の地図を読み込むまで（読めなければずっと）は null で、その間は避け方の段の線を
   * 地図のライブラリの既定の太さで描く。 */
  readonly basemapRoadWidth: BasemapRoadWidth | null;
};

const NO_DATA_VALUE = ROAD.noDataValue;

/** 道の層`layerId`の値。区分の外の道は空文字。 */
function valueOf(layerId: string): unknown {
  return ["to-string", ["get", layerId]];
}

/** 層の値で描く区分の式。区分の組は`order`で一番先の区分の鍵で、区分の外とデータなしは値のまま。 */
function drawnValueOf(layer: RoadMapLayerView, order: readonly string[]): unknown {
  const value = valueOf(layer.id);
  return order.length === 0
    ? value
    : ["case", ...order.flatMap((key) => [hasMemberExpression(value, key), key]), value];
}

/** 道の地図の線の層の値（層のid→値。地図の線の色と同じ値）で、「地図に表示する情報」で出している道の層の先頭の層で入る凡例の行の
 * 全部（2つ以上の区分に当たる道は、今の避け方の段で強い順）。道の層を出していなければ空。 */
export function shownRoadTracksOf(
  values: Readonly<Record<string, string>>,
  layers: readonly RoadMapLayerView[],
  visible: Readonly<Record<string, boolean>>,
  avoidance: AvoidanceChoice,
): readonly RoadTrackRow[] {
  const layer = layers.find((candidate) => visible[candidate.id] === true);
  if (layer === undefined) return [];
  return roadTrackRowsOf(layer, values[layer.id] ?? null, classKeysByStrength(avoidance, layer));
}

/** 区分ごとの色。区分の外（その他）は薄い灰。 */
function colorExpression(layer: RoadMapLayerView, value: unknown): unknown {
  const pairs = layer.classes.flatMap((roadClass) => [roadClass.key, roadClass.color]);
  return pairs.length === 0 ? palette.semantic.no_data : ["match", value, ...pairs, palette.semantic.no_data];
}

/** 実線が描く道。凡例で隠した行と、データなしの道（破線の線が描く）を落とす。 */
function solidFilter(layer: RoadMapLayerView, value: unknown, hiddenKeys: readonly string[]): FilterSpecification {
  const classKeys = layer.classes.map((roadClass) => roadClass.key);
  const hiddenClasses = classKeys.filter((key) => hiddenKeys.includes(key));
  return [
    "all",
    ["!=", value, NO_DATA_VALUE],
    ["!", valueInExpression(value, hiddenClasses)],
    ...(hiddenKeys.includes(ROAD_OTHER_KEY) ? [valueInExpression(value, classKeys)] : []),
  ] as unknown as FilterSpecification;
}

type ChoiceRow = AvoidanceChoice["rows"][number];

/** 行の並び`rows`のどれかに当たる道の条件。 */
function anyRowExpression(rows: readonly ChoiceRow[]): unknown {
  return ["any", ...rows.map((row) => hasMemberExpression(valueOf(row.section), row.classKey))];
}

/** 道ごとの組んだ段の鍵の式。全部の行（`shown`によらない）を数える: 層（`section`）の中は当たる行の段のうち強いもの（`strength`。同じ強さなら行の並びで先）を
 * 取り、層どうしは段の数（`step`）を足して、配られた段の数の両端で止めた段。段の数の無い段（通らない）の行に当たる道は、その段。
 * 探索の倍率の段と同じ答えになることは、backend が出す表（`road-avoidance-expectations.json`）の全行で確かめる。 */
function avoidanceLevelExpression(choice: AvoidanceChoice): unknown {
  const levelOf = new Map(choice.levels.map((level) => [level.key, level]));
  // 強い段の行から当てる（sort は安定なので、同じ強さなら配られた行の並びで先の行）。
  const byStrength = [...choice.rows].sort((a, b) => levelOf.get(b.level)!.strength - levelOf.get(a.level)!.strength);
  // 層ごとの、取った段の数（当たらなければ0）。
  const sectionSteps = [...new Set(choice.rows.map((row) => row.section))].flatMap((section) => {
    const cases = byStrength.flatMap((row) => {
      const { step } = levelOf.get(row.level)!;
      return row.section !== section || step === null || step === 0
        ? []
        : [hasMemberExpression(valueOf(row.section), row.classKey), step];
    });
    return cases.length === 0 ? [] : [["case", ...cases, 0]];
  });
  const steps = choice.levels.flatMap(({ step }) => (step === null ? [] : [step]));
  const sum = sectionSteps.length <= 1 ? (sectionSteps[0] ?? 0) : ["+", ...sectionSteps];
  const byStep =
    steps.length === 0
      ? ""
      : [
          "match",
          ["max", Math.min(...steps), ["min", Math.max(...steps), sum]],
          ...choice.levels.flatMap(({ key, step }) => (step === null ? [] : [step, key])),
          "",
        ];
  const absolute = choice.levels.flatMap(({ key, step }) => {
    const rows = step === null ? choice.rows.filter((row) => row.level === key) : [];
    return rows.length === 0 ? [] : [anyRowExpression(rows), key];
  });
  return absolute.length === 0 ? byStep : ["case", ...absolute, byStep];
}

/** 区分に入る道は濃く、それ以外（その他・データなし）は薄く（消さずに薄くする）。 */
function opacityExpression(layer: RoadMapLayerView, value: unknown): unknown {
  const keys = layer.classes.map((roadClass) => roadClass.key);
  return keys.length === 0 ? ROAD.unknownOpacity : ["match", value, keys, ROAD.knownOpacity, ROAD.unknownOpacity];
}

/** 出ている本数から、対称に割り付けた横位置。1本なら0。 */
function offsetsFor(visibleCount: number): readonly number[] {
  return Array.from({ length: visibleCount }, (_, index) => (index - (visibleCount - 1) / 2) * ROAD.trackOffsetStepPx);
}

export const roadLineGroup = declareGroup<RoadLineState>((state) => {
  const inspectedSource: SceneSourceEntry = {
    id: ROAD_INSPECTED_SOURCE_ID,
    spec: { type: "geojson" },
    data: {
      type: "FeatureCollection",
      features:
        state.inspectedShape === null
          ? []
          : [
              {
                type: "Feature",
                properties: {},
                geometry:
                  state.inspectedShape.length === 1
                    ? { type: "Point", coordinates: state.inspectedShape[0] }
                    : { type: "LineString", coordinates: state.inspectedShape },
              },
            ],
    },
  };
  const inspected: SceneLayerEntry = {
    role: "inspected",
    tier: "observedLine",
    source: ROAD_INSPECTED_SOURCE_ID,
    type: "line",
    paint: { "line-color": palette.semantic.inspected, "line-width": ROAD.inspectedWidthPx, "line-opacity": 1 },
    filter: ["==", ["geometry-type"], "LineString"],
    visible: state.inspectedShape !== null,
  };
  // 地点・点の小窓が指す所。選んだ道と同じ色の丸に白い縁を付け、その外に暗い細線を引く（白い縁だけでは淡い地図の地に溶ける）。
  // MapLibre の丸の縁は1本なので、暗い細線は一回り大きい丸を下に敷いて描く。
  const inspectedPointHalo: SceneLayerEntry = {
    role: "inspectedPointHalo",
    tier: "observedLine",
    source: ROAD_INSPECTED_SOURCE_ID,
    type: "circle",
    paint: {
      "circle-color": palette.semantic.mark_halo,
      "circle-radius": INSPECTED_POINT_RADIUS_PX + INSPECTED_POINT_STROKE_PX + INSPECTED_POINT_HALO_PX,
    },
    filter: ["==", ["geometry-type"], "Point"],
    visible: state.inspectedShape !== null,
  };
  const inspectedPoint: SceneLayerEntry = {
    role: "inspectedPoint",
    tier: "observedLine",
    source: ROAD_INSPECTED_SOURCE_ID,
    type: "circle",
    paint: {
      "circle-color": palette.semantic.inspected,
      "circle-radius": INSPECTED_POINT_RADIUS_PX,
      "circle-stroke-color": palette.semantic.mark_stroke,
      "circle-stroke-width": INSPECTED_POINT_STROKE_PX,
    },
    filter: ["==", ["geometry-type"], "Point"],
    visible: state.inspectedShape !== null,
  };
  // 押した所の丸は地点の印の下に隠れるので、印の外を輪で囲んで、印が密な所でもどの印の小窓かを見せる。
  const inspectedRing: SceneLayerEntry[] = INSPECTED_RING_STROKES.map(({ part, color, widthPx }) => ({
    role: `inspectedRing-${part}`,
    tier: "observedLine",
    source: ROAD_INSPECTED_SOURCE_ID,
    type: "circle",
    paint: {
      "circle-opacity": 0,
      "circle-radius": INSPECTED_RING_RADIUS_PX,
      "circle-stroke-color": color,
      "circle-stroke-width": widthPx,
    },
    filter: ["==", ["geometry-type"], "Point"],
    visible: state.inspectedShape !== null,
  }));
  const tiles = state.tiles;

  const sources: readonly SceneSourceEntry[] = [inspectedSource, roadTileSource(ROAD_LINE_TILE_LAYER, tiles)];

  // 区分の色で描く層。道路の色を避け方ごとにしている間は無い。
  const shown = state.byAvoidance ? [] : state.layers.filter((layer) => state.visible[layer.id] === true);
  const offsets = offsetsFor(shown.length);
  const offsetOf = new Map(shown.map((layer, index) => [layer.id, offsets[index] ?? 0]));

  const line = {
    tier: "observedLine",
    source: ROAD_LINE_SOURCE_ID,
    sourceLayer: tiles.sourceLayer,
    type: "line",
  } as const;
  const layers: SceneLayerEntry[] = state.layers.flatMap((layer) => {
    const hiddenKeys = state.hiddenKeys[layer.id] ?? [];
    const visible = shown.includes(layer);
    const offset = offsetOf.get(layer.id) ?? 0;
    const drawn = drawnValueOf(layer, classKeysByStrength(state.avoidance, layer));
    return [
      {
        ...line,
        role: layer.id,
        paint: {
          "line-color": colorExpression(layer, drawn),
          "line-width": ROAD.lineWidthPx,
          "line-opacity": opacityExpression(layer, drawn),
          "line-offset": offset,
        },
        filter: solidFilter(layer, drawn, hiddenKeys),
        visible,
      },
      // データなしの道だけを、薄い破線で描く。
      {
        ...line,
        role: `${layer.id}-no-data`,
        paint: {
          "line-color": palette.semantic.no_data,
          "line-width": ROAD.lineWidthPx,
          "line-opacity": ROAD.unknownOpacity,
          "line-dasharray": ["literal", [...mapDisplay.noDataDash]],
          "line-offset": offset,
        },
        filter: ["==", valueOf(layer.id), NO_DATA_VALUE] as FilterSpecification,
        visible: visible && layer.has_no_data && !hiddenKeys.includes(LEGEND_NO_DATA_KEY),
      },
    ];
  });

  // 道の区分ごとの避け方。道ごとの組んだ段の色で不透明に塗る。太さは背景の地図がその道を描く太さに、横に分けて並べた道の線の層を
  // 覆う幅を足す。
  const tracksSpread = 2 * Math.max(0, ...offsets.map(Math.abs));
  const shownRows = state.avoidance.rows.filter((row) => row.shown);
  const avoidanceLevel = avoidanceLevelExpression(state.avoidance);
  const width = state.basemapRoadWidth;
  layers.push({
    ...line,
    role: ROAD_AVOIDANCE_ROLE,
    paint: {
      // 描くのは塗る行（`shown`）のどれかに当たり、組んだ段が塗る段（`shown`）の道だけ（下の絞り込み）。
      "line-color":
        shownRows.length === 0
          ? palette.semantic.hidden
          : [
              "match",
              avoidanceLevel,
              ...state.avoidance.levels.flatMap(({ key, color }) => [key, color]),
              palette.semantic.hidden,
            ],
      ...(width === null ? {} : { "line-width": width((widthPx) => widthPx + tracksSpread) }),
      "line-opacity": 1,
    },
    filter: [
      "all",
      anyRowExpression(shownRows),
      valueInExpression(
        avoidanceLevel,
        state.avoidance.levels.flatMap(({ key, shown }) => (shown ? [key] : [])),
      ),
    ] as unknown as FilterSpecification,
    visible: state.avoidanceShown,
  });

  layers.push(inspected, inspectedPointHalo, inspectedPoint, ...inspectedRing);

  return { sources, layers };
});
