/** 道に規制を描く層（`lib/mapDisplay/regulationLayers.ts: REGULATION_LAYERS`。地図の層「自転車の通行規制」と「警察の交通規制
 * （参考記録）」）。どの層も、宣言の種類の行をタイルの`kindProperty`の値で引き、同じ部品で描く: 通れない道の縞、一方通行の道の走れる
 * 向きの帯（山形が走れる向きを指す）、曲がる所の印（入る向きに回した標識か、白抜きの丸）、一時停止の丸。曲がる所と一時停止は
 * 密な点なので`regionApi.ts: DENSE_POINT_MIN_ZOOM`から描く。
 *
 * 縞は、行に入る値を持ち、走れる向きを持たない線（走れる向きを持つ道は通れるので帯で描く）。帯は走れる向きを持つ線で、帯で描く行が
 * 1つでも出ている間に描く。置き場所は層の宣言で、道の上に背景の地図が道を描く太さで描くか、道の縁の外へずらして細く描く。
 * 押せる層は、細い線と小さな印を押しやすいよう、透明の太い線と大きな丸を当たりにして重ねる。描く値は backend がタイルに焼き、
 * ここは読んで描くだけにする。
 */
import type { FilterSpecification } from "maplibre-gl";

import palette from "@/types/generated/palette.json";

import type { MapTheme } from "@/lib/mapTheme";

import type { BasemapRoadWidth } from "@/features/map/layers/basemapRoadWidth";
import { regulationPatterns } from "@/features/map/layers/regulationPatterns";
import { DENSE_POINT_MIN_ZOOM, type RoadTileLayer } from "@/features/map/regionApi";
import { declareGroup, type SceneLayerEntry } from "@/features/map/scene/mapSceneGroups";
import { valueInExpression } from "@/features/map/scene/sceneBuilders";
import { roadTileSource, roadTileSourceId, type RoadTiles } from "@/features/map/scene/groups/roadLines";
import {
  REGULATION,
  REGULATION_LAYERS,
  REGULATION_REST_KEY,
  kindValues,
  kindsOf,
  type RegulationLayer,
  type RegulationMark,
} from "@/lib/mapDisplay/regulationLayers";

/** 押して小窓を開く対象（押せる層の id）。 */
export const REGULATION_TAP_TARGETS: readonly string[] = REGULATION_LAYERS.filter((layer) => layer.tap !== null).map(
  (layer) => layer.id,
);

export type RegulationState = {
  /** 道の区間の線のタイルの名前ごとの配信先。 */
  readonly tiles: Readonly<Record<RoadTileLayer, RoadTiles>>;
  /** 層の id ごとの表示ON/OFF。 */
  readonly visible: Readonly<Record<string, boolean>>;
  /** 層の id ごとの、凡例で隠した行の鍵。 */
  readonly hiddenKeys: Readonly<Record<string, readonly string[]>>;
  /** 背景の地図が道を描く太さの式。背景の地図を読み込むまで（読めなければずっと）は null で、その間は道の上の縞・帯を地図の
   * ライブラリの既定の太さで、道の脇の縞・帯を太さ0の道の脇に描く（縞は安全の印なので、太さが分からなくても消さない）。 */
  readonly roadWidth: BasemapRoadWidth | null;
  /** 地図の地の明るさ。縞・帯・点を、その地から浮く色で描く。 */
  readonly theme: MapTheme;
};

/** 線で描く絵と、点で描く絵。 */
const LINE_MARKS: readonly RegulationMark[] = ["stripe", "band"];
const POINT_MARKS: readonly RegulationMark[] = ["stop", "turn"];
/** 地の明るさごとの、層とその絵（宣言だけから決まるので一度だけ作る）。 */
const LAYERS_ON: Readonly<Record<MapTheme, readonly Layered[]>> = {
  light: REGULATION_LAYERS.map((layer) => ({ layer, patterns: regulationPatterns(layer, "light") })),
  dark: REGULATION_LAYERS.map((layer) => ({ layer, patterns: regulationPatterns(layer, "dark") })),
};
type Layered = { readonly layer: RegulationLayer; readonly patterns: ReturnType<typeof regulationPatterns> };
/** 当たりの線の太さと、当たりの丸の半径（px）。指で押せる大きさ。 */
const HIT_LINE_WIDTH_PX = 16;
const HIT_RADIUS_PX = 12;

/** 縞の層が描く道: 行に入る値を持ち、走れる向きを持たない線。隠した行の値と、どの種類にも当たらない行（`rest`）を隠しているか
 * 宣言に無ければ、どの種類の値でもない道を落とす。 */
function stripeFilter(layer: RegulationLayer, hiddenKeys: readonly string[]): FilterSpecification {
  const value = ["get", layer.kindProperty];
  const restHidden = layer.rest === null || hiddenKeys.includes(REGULATION_REST_KEY);
  return [
    "all",
    ["has", layer.kindProperty],
    ["!", ["has", REGULATION.oneWayProperty]],
    ["!", valueInExpression(value, kindValues(kindsOf(layer, LINE_MARKS, hiddenKeys, true)))],
    ...(restHidden ? [valueInExpression(value, kindValues(kindsOf(layer, LINE_MARKS, [])))] : []),
  ] as unknown as FilterSpecification;
}

/** 道の脇に描く層の、縞・帯の中心のずらし: 道の縁（太さの半分）から間を空けた所。道の上に重なる層の縞・帯は道の太さで描くので、
 * その外に出る。ずらすのは区間の向きの左（負のずれ）: 上下線を分けて描いた道は左側通行の向きに引かれるので、左が外側になり、
 * 反対の車線に重ならない。 */
function besideOffset(beside: NonNullable<RegulationLayer["beside"]>, roadWidth: BasemapRoadWidth | null): unknown {
  const offsetFrom = (widthPx: number) => -(widthPx / 2 + beside.gapPx + beside.bandWidthPx / 2);
  return roadWidth?.(offsetFrom) ?? offsetFrom(0);
}

/** 層`layer`（絵`patterns`）の、場面のソースと描く層と絵。 */
function regulationParts({ layer, patterns }: Layered, state: RegulationState) {
  const tiles = state.tiles[layer.roadLayer];
  const source = roadTileSourceId(layer.roadLayer);
  const shown = state.visible[layer.id] === true;
  const hiddenKeys = state.hiddenKeys[layer.id] ?? [];
  const color = patterns.color;
  const shownOf = (mark: RegulationMark) => kindsOf(layer, [mark], hiddenKeys);
  const valueIn = (mark: RegulationMark) =>
    valueInExpression(["get", layer.kindProperty], kindValues(shownOf(mark))) as FilterSpecification;
  const base = { tier: "restriction", source, sourceLayer: tiles.sourceLayer } as const;

  const beside = layer.beside;
  const offsetPaint = beside === null ? {} : { "line-offset": besideOffset(beside, state.roadWidth) };
  const linePaint =
    beside !== null
      ? { "line-width": beside.bandWidthPx, ...offsetPaint }
      : state.roadWidth === null
        ? {}
        : { "line-width": state.roadWidth() };
  const pattern = (role: string, image: string, filter: unknown, visible: boolean): SceneLayerEntry => ({
    ...base,
    role,
    type: "line",
    paint: { "line-pattern": image, ...linePaint },
    filter: filter as FilterSpecification,
    visible: shown && visible,
  });
  const bandShown = shownOf("band").length > 0;
  const layers: SceneLayerEntry[] = [
    pattern("stripe", patterns.ids.stripe, stripeFilter(layer, hiddenKeys), true),
    pattern("along", patterns.ids.along, ["==", ["get", REGULATION.oneWayProperty], REGULATION.oneWayAlong], bandShown),
    pattern(
      "against",
      patterns.ids.against,
      ["==", ["get", REGULATION.oneWayProperty], REGULATION.oneWayAgainst],
      bandShown,
    ),
  ];
  if (layer.stop !== null) {
    layers.push({
      ...base,
      role: "stop",
      type: "circle",
      minzoom: DENSE_POINT_MIN_ZOOM,
      paint: { "circle-radius": layer.stop.radiusPx, "circle-color": color },
      filter: valueIn("stop"),
      visible: shown && shownOf("stop").length > 0,
    });
  }
  const turn = layer.turn;
  const turnShown = shown && shownOf("turn").length > 0;
  layers.push(
    turn.style === "sign"
      ? // 標識は交差点に入る向きに合わせて回し、交差点の手前の左に置く（ずらしも絵と一緒に回る）。
        {
          ...base,
          role: "turn",
          type: "symbol",
          minzoom: DENSE_POINT_MIN_ZOOM,
          paint: {},
          layout: {
            "icon-image": ["concat", patterns.ids.turnSign, ["get", turn.property]],
            "icon-rotate": ["get", turn.bearingProperty],
            "icon-rotation-alignment": "map",
            "icon-offset": ["literal", [-turn.sizePx, turn.setbackPx]],
            "icon-allow-overlap": true,
            "icon-ignore-placement": true,
          },
          filter: ["has", turn.property],
          visible: turnShown,
        }
      : {
          ...base,
          role: "turn",
          type: "circle",
          minzoom: DENSE_POINT_MIN_ZOOM,
          paint: {
            "circle-radius": turn.radiusPx,
            "circle-color": color,
            "circle-opacity": 0,
            "circle-stroke-color": color,
            "circle-stroke-width": turn.widthPx,
          },
          filter: valueIn("turn"),
          visible: turnShown,
        },
  );
  if (layer.tap !== null) {
    const lineKinds = kindsOf(layer, LINE_MARKS, hiddenKeys);
    const pointKinds = kindsOf(layer, POINT_MARKS, hiddenKeys);
    layers.push(
      {
        ...base,
        role: "line-hit",
        type: "line",
        paint: {
          "line-color": palette.semantic.hit,
          "line-opacity": 0,
          "line-width": HIT_LINE_WIDTH_PX,
          ...offsetPaint,
        },
        filter: valueInExpression(["get", layer.kindProperty], kindValues(lineKinds)) as FilterSpecification,
        visible: shown && lineKinds.length > 0,
        hitTargets: [layer.id],
      },
      {
        ...base,
        role: "mark-hit",
        type: "circle",
        minzoom: DENSE_POINT_MIN_ZOOM,
        paint: { "circle-color": palette.semantic.hit, "circle-opacity": 0, "circle-radius": HIT_RADIUS_PX },
        filter: valueInExpression(["get", layer.kindProperty], kindValues(pointKinds)) as FilterSpecification,
        visible: shown && pointKinds.length > 0,
        hitTargets: [layer.id],
      },
    );
  }
  return {
    source: roadTileSource(layer.roadLayer, tiles),
    layers: layers.map((entry) => ({ ...entry, role: `${layer.id}-${entry.role}` })),
    images: patterns.images,
  };
}

export const regulationGroup = declareGroup<RegulationState>((state) => {
  const parts = LAYERS_ON[state.theme].map((entry) => regulationParts(entry, state));
  return {
    sources: parts.map((part) => part.source),
    layers: parts.flatMap((part) => part.layers),
    images: parts.flatMap((part) => part.images),
  };
});
