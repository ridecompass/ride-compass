/** 道の線の層（画面の設定の`road_classes.map_layers`。分け方1つが層1つ）と、道路タブを地図で見ている間に道路タブの段を道に
 * 塗る線と、詳細を見ている道の強調。
 *
 * 道の層の値（区分の鍵か「データなし」）はbackendが決めて路面タイルに焼き（層のidのプロパティ。区分の外の道は持たない）、地図は
 * それを読んで塗るだけにする——ルートの区間の帯と同じ値になる。凡例で隠した行は絞り込みで落とし、データなしの道は破線だけの
 * 線で描く（実線は落とす）。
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

import { sceneSourceId, valueInExpression } from "@/features/map/scene/sceneBuilders";
import { LEGEND_NO_DATA_KEY } from "@/lib/mapDisplay/mapColorLegend";
import { ROAD_OTHER_KEY, roadTrackRowOf, type RoadTrackRow } from "@/lib/mapDisplay/roadTracks";
import type { AvoidanceChoice } from "@/lib/roadAvoidance";
import type { BasemapRoadWidth } from "@/features/map/layers/basemapRoadWidth";
import {
  LEGAL_RESTRICTION_IMAGES,
  LEGAL_STRIPE_IMAGE_ID,
  ONE_WAY_AGAINST_IMAGE_ID,
  ONE_WAY_ALONG_IMAGE_ID,
  SLOW_ZONE_IMAGE_ID,
  TURN_SIGN_IMAGE_PREFIX,
} from "@/features/map/layers/legalRestrictionPatterns";
import type { RoadMapLayerView } from "@/types/route";

import { declareGroup, type SceneLayerEntry, type SceneSourceEntry } from "@/features/map/scene/mapSceneGroups";

const ROAD = mapDisplay.road;

/** 道路タブの段を地図の道に塗る線の役割。 */
export const ROAD_AVOIDANCE_ROLE = "roadAvoidance";

export const ROAD_LINE_SOURCE_ID = sceneSourceId("road-tiles");
const ROAD_INSPECTED_SOURCE_ID = sceneSourceId("road-inspected");

export type RoadLineState = {
  /** 道の線の層。**画面の設定が届くまでは空**。 */
  readonly layers: readonly RoadMapLayerView[];
  /** タイルの配信先。 */
  readonly tiles: {
    readonly urls: readonly string[];
    readonly sourceLayer: string;
    readonly minZoom: number;
    readonly maxZoom: number;
  };
  /** 層の鍵ごとの表示ON/OFF。 */
  readonly visible: Readonly<Record<string, boolean>>;
  /** 層の鍵ごとの、凡例で隠した行の鍵。 */
  readonly hiddenKeys: Readonly<Record<string, readonly string[]>>;
  /** 地図の道に塗る、道路タブの段。 */
  readonly avoidance: AvoidanceChoice;
  /** 道路タブを地図で見ているか（道路タブを出していて「地図で見る」がON）。見ている間は、どの道も段の色で塗り、下の地図を薄める。 */
  readonly avoidanceShown: boolean;
  /** 詳細を見ている道の線の形（経度, 緯度）。開いていなければ null。 */
  readonly inspectedShape: readonly (readonly [number, number])[] | null;
  /** 地図の層「自転車の通行規制」を出しているか。 */
  readonly legalShown: boolean;
  /** 背景の地図が道を描く太さの式。背景の地図を読み込むまで（読めなければずっと）は null で、その間は縞・帯と道路タブの段の線を
   * 地図のライブラリの既定の太さで描く（縞は安全の印なので、太さが分からなくても消さない）。 */
  readonly basemapRoadWidth: BasemapRoadWidth | null;
};

const LEGAL = mapDisplay.legalRestriction;

/** 凡例の行を持つ規制の種類。 */
export type RegulationKindKey = keyof typeof LEGAL.regulationKinds;

/** 規制の種類を描く絵。縞は種類の通行禁止の名前（`hardFilterValues`）で引くので、帯・標識で描く種類も、どの向きにも通れない道は
 * 縞で描かれる。 */
export type RegulationMark = (typeof LEGAL.regulationKinds)[RegulationKindKey]["mark"];

/** 層「自転車の通行規制」の凡例の、規制の種類に当たらない行の鍵（ほかの行の鍵は規制の種類）。 */
export const LEGAL_ALWAYS_STRIPE_KEY = "stripe";
export const LEGAL_SLOW_KEY = "slow";

const REGULATION_KINDS = Object.keys(LEGAL.regulationKinds) as RegulationKindKey[];

/** 縞の層が描く道。凡例で隠した種類の通行禁止の名前と、規制の種類に当たらない行を隠していれば、どの種類の名前でもない道を落とす。 */
function stripeFilter(hiddenKeys: readonly string[]): FilterSpecification {
  const value = ["get", LEGAL.hardFilterProperty];
  const namesOf = (kinds: readonly RegulationKindKey[]) =>
    kinds.flatMap((kind) => LEGAL.regulationKinds[kind].hardFilterValues);
  return [
    "all",
    ["has", LEGAL.hardFilterProperty],
    ["!", valueInExpression(value, namesOf(REGULATION_KINDS.filter((kind) => hiddenKeys.includes(kind))))],
    ...(hiddenKeys.includes(LEGAL_ALWAYS_STRIPE_KEY) ? [valueInExpression(value, namesOf(REGULATION_KINDS))] : []),
  ] as unknown as FilterSpecification;
}

/** 絵`mark`で描く種類の行が1つでも出ているか。 */
function markShown(mark: RegulationMark, hiddenKeys: readonly string[]): boolean {
  return REGULATION_KINDS.some((kind) => LEGAL.regulationKinds[kind].mark === mark && !hiddenKeys.includes(kind));
}

const NO_DATA_VALUE = ROAD.noDataValue;

/** 道の層`layerId`の値。区分の外の道は空文字。 */
function valueOf(layerId: string): unknown {
  return ["to-string", ["get", layerId]];
}

/** 道の地図の線の層の値（層のid→値。地図の線の色と同じ値）で、「表示」で出している道の層の先頭の層で入る凡例の行。道の層を
 * 出していなければ null。 */
export function shownRoadTrackOf(
  values: Readonly<Record<string, string>>,
  layers: readonly RoadMapLayerView[],
  visible: Readonly<Record<string, boolean>>,
): RoadTrackRow | null {
  const layer = layers.find((candidate) => visible[candidate.id] === true);
  if (layer === undefined) return null;
  return roadTrackRowOf(layer, values[layer.id] ?? null);
}

/** 区分ごとの色。区分の外（その他）は薄い灰。 */
function colorExpression(layer: RoadMapLayerView): unknown {
  const pairs = layer.classes.flatMap((roadClass) => [roadClass.key, roadClass.color]);
  return pairs.length === 0
    ? palette.semantic.no_data
    : ["match", valueOf(layer.id), ...pairs, palette.semantic.no_data];
}

/** 実線が描く道。凡例で隠した行と、データなしの道（破線の線が描く）を落とす。 */
function solidFilter(layer: RoadMapLayerView, hiddenKeys: readonly string[]): FilterSpecification {
  const value = valueOf(layer.id);
  const classKeys = layer.classes.map((roadClass) => roadClass.key);
  const hiddenClasses = classKeys.filter((key) => hiddenKeys.includes(key));
  return [
    "all",
    ["!=", value, NO_DATA_VALUE],
    ["!", valueInExpression(value, hiddenClasses)],
    ...(hiddenKeys.includes(ROAD_OTHER_KEY) ? [valueInExpression(value, classKeys)] : []),
  ] as unknown as FilterSpecification;
}

/** 塗る段ごとの、色とその段の行に当たる道の条件（強い段から。行の無い段は無い）。どの行にも当たらない道は塗らない。 */
function avoidanceConditions(choice: AvoidanceChoice): readonly (readonly [string, unknown])[] {
  return [...choice.levels].reverse().flatMap(({ key: level, color }) => {
    // タイルのプロパティごとに、この段にした値（プロパティ1つにつき比べ1つ）。
    const classKeys = new Map<string, string[]>();
    for (const row of choice.rows) {
      if (row.level === level) {
        classKeys.set(row.section, [...(classKeys.get(row.section) ?? []), row.classKey]);
      }
    }
    return classKeys.size === 0
      ? []
      : [
          [
            color,
            ["any", ...[...classKeys].map(([section, keys]) => valueInExpression(valueOf(section), keys))],
          ] as const,
        ];
  });
}

/** 区分に入る道は濃く、それ以外（その他・データなし）は薄く（消さずに薄くする）。 */
function opacityExpression(layer: RoadMapLayerView): unknown {
  const keys = layer.classes.map((roadClass) => roadClass.key);
  return keys.length === 0
    ? ROAD.unknownOpacity
    : ["match", valueOf(layer.id), keys, ROAD.knownOpacity, ROAD.unknownOpacity];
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
          : [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: state.inspectedShape } }],
    },
  };
  const inspected: SceneLayerEntry = {
    role: "inspected",
    tier: "observedLine",
    source: ROAD_INSPECTED_SOURCE_ID,
    type: "line",
    paint: { "line-color": palette.semantic.inspected, "line-width": ROAD.inspectedWidthPx, "line-opacity": 1 },
    visible: state.inspectedShape !== null,
  };
  const tiles = state.tiles;

  const sources: readonly SceneSourceEntry[] = [
    inspectedSource,
    {
      id: ROAD_LINE_SOURCE_ID,
      spec: {
        type: "vector",
        minzoom: tiles.minZoom,
        maxzoom: tiles.maxZoom,
      },
      tiles: tiles.urls,
    },
  ];

  const shown = state.layers.filter((layer) => state.visible[layer.id] === true);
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
    const visible = state.visible[layer.id] === true;
    const offset = offsetOf.get(layer.id) ?? 0;
    return [
      {
        ...line,
        role: layer.id,
        paint: {
          "line-color": colorExpression(layer),
          "line-width": ROAD.lineWidthPx,
          "line-opacity": opacityExpression(layer),
          "line-offset": offset,
        },
        filter: solidFilter(layer, hiddenKeys),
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

  // 道路タブの段。道ごとの一番強い段の色で、道の線の層の上を不透明に塗る（段の色が道の層の色に混ざらない）。太さは背景の地図が
  // その道を描く太さに、横に分けて並べた道の線の層を覆う幅を足す。
  const tracksSpread = 2 * Math.max(0, ...offsets.map(Math.abs));
  const avoided = avoidanceConditions(state.avoidance);
  const width = state.basemapRoadWidth;
  layers.push({
    ...line,
    role: ROAD_AVOIDANCE_ROLE,
    paint: {
      // 当たる段のうち一番強いものの色（強い段から順に当てる）。描くのはどれかの段の行に当たる道だけ（下の絞り込み）。
      "line-color":
        avoided.length === 0
          ? palette.semantic.hidden
          : ["case", ...avoided.flatMap(([color, condition]) => [condition, color]), palette.semantic.hidden],
      ...(width === null ? {} : { "line-width": width(tracksSpread) }),
      "line-opacity": 1,
    },
    filter: ["any", ...avoided.map(([, condition]) => condition)] as unknown as FilterSpecification,
    visible: state.avoidanceShown,
  });

  // 徐行の道の帯と、通行禁止の道の縞と、一方通行の道の走れる向きの帯（帯の山形は、地図が辿れるとする向きを指す）。太さは背景の地図がその道を
  // 描く太さ。一方通行の帯は、徐行の帯の上でも向きが読めるよう最後に描く。
  const legalHidden = state.hiddenKeys[LEGAL.layerId] ?? [];
  const bandShown = markShown("band", legalHidden);
  const restriction = (role: string, image: string, filter: unknown, shown: boolean): SceneLayerEntry => ({
    ...line,
    tier: "restriction",
    role,
    paint: { "line-pattern": image, ...(width === null ? {} : { "line-width": width(0) }) },
    filter: filter as FilterSpecification,
    visible: state.legalShown && shown,
  });
  layers.push(
    restriction(
      `${LEGAL.layerId}-slow`,
      SLOW_ZONE_IMAGE_ID,
      ["has", LEGAL.slowZoneProperty],
      !legalHidden.includes(LEGAL_SLOW_KEY),
    ),
    restriction(`${LEGAL.layerId}-stripe`, LEGAL_STRIPE_IMAGE_ID, stripeFilter(legalHidden), true),
    restriction(
      `${LEGAL.layerId}-along`,
      ONE_WAY_ALONG_IMAGE_ID,
      ["==", ["get", LEGAL.oneWayProperty], LEGAL.oneWayAlong],
      bandShown,
    ),
    restriction(
      `${LEGAL.layerId}-against`,
      ONE_WAY_AGAINST_IMAGE_ID,
      ["==", ["get", LEGAL.oneWayProperty], LEGAL.oneWayAgainst],
      bandShown,
    ),
  );

  // 曲がる所の禁止の標識。交差点に入る向きに合わせて回し、交差点の手前の左に置く（ずらしも絵と一緒に回る）。
  layers.push({
    role: `${LEGAL.layerId}-turn`,
    tier: "restriction",
    source: ROAD_LINE_SOURCE_ID,
    sourceLayer: tiles.sourceLayer,
    type: "symbol",
    minzoom: LEGAL.turnSignMinZoom,
    paint: {},
    layout: {
      "icon-image": ["concat", TURN_SIGN_IMAGE_PREFIX, ["get", LEGAL.turnSignProperty]],
      "icon-rotate": ["get", LEGAL.turnSignBearingProperty],
      "icon-rotation-alignment": "map",
      "icon-offset": ["literal", [-LEGAL.turnSignSizePx, LEGAL.turnSignSetbackPx]],
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
    },
    filter: ["has", LEGAL.turnSignProperty],
    visible: state.legalShown && markShown("turnSign", legalHidden),
  });

  layers.push(inspected);

  return { sources, layers, images: LEGAL_RESTRICTION_IMAGES };
});
