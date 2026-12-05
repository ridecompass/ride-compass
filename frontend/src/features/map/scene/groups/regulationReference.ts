/** 地図の層「警察の台帳の交通規制（参考）」。警察の台帳（JARTIC）の写しの規制を、ルートが守る規制の層（`groups/roadLines.ts`の縞・帯・
 * 標識）と見分けがつくよう、別の色で、背景の地図が描く道の縁の外へずらした細い線と小さな印で描く。
 *
 * 描く値（種類・押したときの文・時間を決めた規制か・一方通行の通れる向き）は backend が参考の層のタイルに焼き、ここは読んで描くだけに
 * する。線は区間ごと（点線はいつも、破線は時間を決めた規制）、一時停止は止まる端の塗った丸、曲がる所は入る区間の交差点の端の白抜きの丸。
 * 細い線と印は押しにくいので、透明の太い線と大きな丸を当たりにして重ねる。
 */
import type { FilterSpecification } from "maplibre-gl";

import { mapDisplay } from "@/types/generated/mapDisplay";
import palette from "@/types/generated/palette.json";

import type { BasemapRoadWidth } from "@/features/map/layers/basemapRoadWidth";
import { drawSdfIcon } from "@/features/map/layers/sdfIcon";
import type { MapSceneImage } from "@/features/map/scene/mapScene";
import { declareGroup, type SceneLayerEntry } from "@/features/map/scene/mapSceneGroups";
import { sceneSourceId, valueInExpression } from "@/features/map/scene/sceneBuilders";

const REFERENCE = mapDisplay.regulationReference;
const LEGAL = mapDisplay.legalRestriction;

/** 押して小窓を開く対象。 */
export const REGULATION_REFERENCE_HIT_TARGET = "regulationReference";

export const REGULATION_REFERENCE_SOURCE_ID = sceneSourceId("regulation-reference-tiles");

/** 凡例の行を持つ規制の種類。 */
export type ReferenceKindKey = keyof typeof REFERENCE.kinds;
/** 種類を描く絵（区間の線・一時停止の印・曲がる所の印）。 */
export type ReferenceMark = (typeof REFERENCE.kinds)[ReferenceKindKey]["mark"];

const KINDS = Object.keys(REFERENCE.kinds) as ReferenceKindKey[];

export type RegulationReferenceState = {
  readonly tiles: {
    readonly urls: readonly string[];
    readonly sourceLayer: string;
    readonly attribution: string;
  };
  /** 層を出しているか。 */
  readonly shown: boolean;
  /** 凡例で隠した種類。 */
  readonly hiddenKeys: readonly string[];
  /** 背景の地図が道を描く太さの式。読めるまでは、太さ0の道の脇へずらす。 */
  readonly roadWidth: BasemapRoadWidth | null;
};

/** 絵を細かく描くための画素の倍率（地図へは同じ倍率で登録する）。 */
const PIXEL_RATIO = 2;
const ARROW_ALONG_IMAGE_ID = "regulation-reference-arrow-along";
const ARROW_AGAINST_IMAGE_ID = "regulation-reference-arrow-against";
/** 一方通行の矢じりの一辺（px）。線の脇に収まる大きさ。 */
const ARROW_SIZE_PX = 8;
/** 一方通行の矢じりの間隔（px）。 */
const ARROW_SPACING_PX = 60;
/** 当たりの線の太さと、当たりの丸の半径（px）。指で押せる大きさ。 */
const HIT_LINE_WIDTH_PX = 16;
const HIT_RADIUS_PX = 12;

/** 矢じり（三角）。`along`なら線の進む向き（絵の右）を、そうでなければ逆を指す。 */
function drawArrow(along: boolean): ImageData {
  const size = ARROW_SIZE_PX * PIXEL_RATIO;
  return drawSdfIcon(size, (ctx) => {
    const [tail, tip] = along ? [0.15, 0.9] : [0.85, 0.1];
    ctx.beginPath();
    ctx.moveTo(tail * size, 0.15 * size);
    ctx.lineTo(tip * size, 0.5 * size);
    ctx.lineTo(tail * size, 0.85 * size);
    ctx.closePath();
    ctx.fill();
  });
}

const IMAGES: readonly MapSceneImage[] = [
  {
    id: ARROW_ALONG_IMAGE_ID,
    draw: () => ({ data: drawArrow(true), options: { sdf: true, pixelRatio: PIXEL_RATIO } }),
  },
  {
    id: ARROW_AGAINST_IMAGE_ID,
    draw: () => ({ data: drawArrow(false), options: { sdf: true, pixelRatio: PIXEL_RATIO } }),
  },
];

/** 凡例の見本の塗り（CSS の`background`）: 一辺1の正方形の SVG の中身を、見本の高さへ縮めて置く。 */
function swatch(body: string, repeat: boolean): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1">${body}</svg>`;
  const place = repeat ? "left center / auto 100% repeat-x" : "center / 100% 100% no-repeat";
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${place}`;
}

/** 種類を描く絵ごとの、凡例の見本（地図と同じ色と形。線はいつも効く規制の点線）。 */
export const REFERENCE_MARK_SWATCH: Readonly<
  Record<ReferenceMark, { readonly pattern: string } & ({ readonly line: true } | { readonly diameterPx: number })>
> = (() => {
  const color = palette.semantic.regulation_reference;
  const [dash, gap] = REFERENCE.alwaysDash.map((part) => part / (REFERENCE.alwaysDash[0] + REFERENCE.alwaysDash[1]));
  const stroke = REFERENCE.lineWidthPx / (REFERENCE.turnRadiusPx * 2);
  return {
    line: {
      line: true,
      pattern: swatch(
        `<line x1="0" y1="0.5" x2="1" y2="0.5" stroke="${color}" stroke-width="0.4" stroke-dasharray="${dash} ${gap}"/>`,
        true,
      ),
    },
    stop: {
      diameterPx: REFERENCE.stopRadiusPx * 2,
      pattern: swatch(`<circle cx="0.5" cy="0.5" r="0.5" fill="${color}"/>`, false),
    },
    turn: {
      diameterPx: REFERENCE.turnRadiusPx * 2,
      pattern: swatch(
        `<circle cx="0.5" cy="0.5" r="${0.5 - stroke / 2}" fill="none" stroke="${color}" stroke-width="${stroke}"/>`,
        false,
      ),
    },
  };
})();

/** 絵`mark`で描く種類のうち、凡例で隠していないもの。 */
function shownKindsOf(mark: ReferenceMark, hiddenKeys: readonly string[]): readonly ReferenceKindKey[] {
  return KINDS.filter((kind) => REFERENCE.kinds[kind].mark === mark && !hiddenKeys.includes(kind));
}

function kindFilter(kinds: readonly ReferenceKindKey[], ...more: unknown[]): FilterSpecification {
  return ["all", valueInExpression(["get", REFERENCE.kindProperty], kinds), ...more] as unknown as FilterSpecification;
}

export const regulationReferenceGroup = declareGroup<RegulationReferenceState>((state) => {
  const color = palette.semantic.regulation_reference;
  const lineKinds = shownKindsOf("line", state.hiddenKeys);
  const stopKinds = shownKindsOf("stop", state.hiddenKeys);
  const turnKinds = shownKindsOf("turn", state.hiddenKeys);
  const base = {
    tier: "restriction",
    source: REGULATION_REFERENCE_SOURCE_ID,
    sourceLayer: state.tiles.sourceLayer,
    minzoom: REFERENCE.minZoom,
  } as const;
  const timed = ["has", REFERENCE.timedProperty];
  // 線の中心を、道の縁（太さの半分）から間を空けた所へずらす。道の上に重なるルートの規制の縞・帯は道の太さで描くので、その外に出る。
  // ずらすのは区間の向きの左（負のずれ）: 上下線を分けて描いた道は左側通行の向きに引かれるので、左が外側になり、反対の車線に重ならない。
  const offsetFrom = (widthPx: number) => -(widthPx / 2 + REFERENCE.gapPx + REFERENCE.lineWidthPx / 2);
  const offset = state.roadWidth?.(offsetFrom) ?? offsetFrom(0);
  const arrowOffset = state.roadWidth?.((widthPx) => ["literal", [0, offsetFrom(widthPx)]]) ?? [
    "literal",
    [0, offsetFrom(0)],
  ];
  const dashedLine = (role: string, dash: readonly number[], filter: FilterSpecification): SceneLayerEntry => ({
    ...base,
    role,
    type: "line",
    paint: {
      "line-color": color,
      "line-width": REFERENCE.lineWidthPx,
      "line-offset": offset,
      "line-dasharray": ["literal", [...dash]],
    },
    filter,
    visible: state.shown && lineKinds.length > 0,
  });
  // 一方通行の通れる向きの矢じり。線の向きに回し、線と同じだけ脇へずらす（ずらしも絵と一緒に回る）。
  const arrows = (role: string, image: string, value: string): SceneLayerEntry => ({
    ...base,
    role,
    type: "symbol",
    paint: { "icon-color": color },
    layout: {
      "symbol-placement": "line",
      "symbol-spacing": ARROW_SPACING_PX,
      "icon-image": image,
      "icon-rotation-alignment": "map",
      "icon-offset": arrowOffset,
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
    },
    filter: kindFilter(lineKinds, ["==", ["get", LEGAL.oneWayProperty], value]),
    visible: state.shown && lineKinds.length > 0,
  });
  const layers: SceneLayerEntry[] = [
    dashedLine("line-always", REFERENCE.alwaysDash, kindFilter(lineKinds, ["!", timed])),
    dashedLine("line-timed", REFERENCE.timedDash, kindFilter(lineKinds, timed)),
    arrows("arrow-along", ARROW_ALONG_IMAGE_ID, LEGAL.oneWayAlong),
    arrows("arrow-against", ARROW_AGAINST_IMAGE_ID, LEGAL.oneWayAgainst),
    {
      ...base,
      role: "stop",
      type: "circle",
      paint: { "circle-radius": REFERENCE.stopRadiusPx, "circle-color": color },
      filter: kindFilter(stopKinds),
      visible: state.shown && stopKinds.length > 0,
    },
    {
      ...base,
      role: "turn",
      type: "circle",
      paint: {
        "circle-radius": REFERENCE.turnRadiusPx,
        "circle-color": color,
        "circle-opacity": 0,
        "circle-stroke-color": color,
        "circle-stroke-width": REFERENCE.lineWidthPx,
      },
      filter: kindFilter(turnKinds),
      visible: state.shown && turnKinds.length > 0,
    },
    {
      ...base,
      role: "line-hit",
      type: "line",
      paint: {
        "line-color": palette.semantic.hit,
        "line-opacity": 0,
        "line-width": HIT_LINE_WIDTH_PX,
        "line-offset": offset,
      },
      filter: kindFilter(lineKinds),
      visible: state.shown && lineKinds.length > 0,
      hitTargets: [REGULATION_REFERENCE_HIT_TARGET],
    },
    {
      ...base,
      role: "mark-hit",
      type: "circle",
      paint: { "circle-color": palette.semantic.hit, "circle-opacity": 0, "circle-radius": HIT_RADIUS_PX },
      filter: kindFilter([...stopKinds, ...turnKinds]),
      visible: state.shown && stopKinds.length + turnKinds.length > 0,
      hitTargets: [REGULATION_REFERENCE_HIT_TARGET],
    },
  ];
  return {
    sources: [
      {
        id: REGULATION_REFERENCE_SOURCE_ID,
        // 出典は、この層を出している間だけ地図の出典の欄に出る（ルートと常設の表示には使わない）。
        spec: {
          type: "vector",
          minzoom: REFERENCE.minZoom,
          maxzoom: REFERENCE.minZoom,
          attribution: state.tiles.attribution,
        },
        tiles: state.tiles.urls,
      },
    ],
    layers: layers.map((layer) => ({ ...layer, role: `${REFERENCE.layerId}-${layer.role}` })),
    images: IMAGES,
  };
});
