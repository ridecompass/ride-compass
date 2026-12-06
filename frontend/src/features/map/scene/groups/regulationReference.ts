/** 地図の層「警察の交通規制（参考記録）」。警察の台帳（JARTIC）の写しの規制を、ルートが守る規制の層（`groups/roadLines.ts`）と
 * 同じ縞・帯の模様を別の色で、背景の地図が描く道の縁の外へずらして描く。一時停止は止まる端の塗った丸、曲がる所は入る区間の交差点の端の
 * 白抜きの丸で、密な点なので`regionApi.ts: DENSE_POINT_MIN_ZOOM`から描く。
 *
 * 描く値（種類・押したときの文・一方通行の通れる向き）は backend が参考の層のタイルに焼き、ここは読んで描くだけにする。
 * 細い帯と小さな印は押しにくいので、透明の太い線と大きな丸を当たりにして重ねる。
 */
import type { FilterSpecification } from "maplibre-gl";

import { mapDisplay } from "@/types/generated/mapDisplay";
import palette from "@/types/generated/palette.json";

import type { BasemapRoadWidth } from "@/features/map/layers/basemapRoadWidth";
import { restrictionPatterns } from "@/features/map/layers/legalRestrictionPatterns";
import { DENSE_POINT_MIN_ZOOM, ROAD_TILE_MAX_ZOOM, ROAD_TILE_MIN_ZOOM } from "@/features/map/regionApi";
import { declareGroup, type SceneLayerEntry } from "@/features/map/scene/mapSceneGroups";
import { sceneSourceId, valueInExpression } from "@/features/map/scene/sceneBuilders";

const REFERENCE = mapDisplay.regulationReference;
const LEGAL = mapDisplay.legalRestriction;

/** 押して小窓を開く対象。 */
export const REGULATION_REFERENCE_HIT_TARGET = "regulationReference";

export const REGULATION_REFERENCE_SOURCE_ID = sceneSourceId("regulation-reference-tiles");

/** 凡例の行を持つ規制の種類。 */
export type ReferenceKindKey = keyof typeof REFERENCE.kinds;
/** 種類を描く絵（縞・帯・一時停止の印・曲がる所の印）。 */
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

/** 縞と帯（模様の形はルートが守る規制と同じで、塗りだけを参考の色にする）。 */
const PATTERNS = restrictionPatterns("regulation-reference", {
  stripe: palette.semantic.regulation_reference,
  stripeGap: palette.semantic.legal_stripe_gap,
  band: palette.semantic.regulation_reference,
  chevron: palette.semantic.one_way_chevron,
});
/** 当たりの線の太さと、当たりの丸の半径（px）。指で押せる大きさ。 */
const HIT_LINE_WIDTH_PX = 16;
const HIT_RADIUS_PX = 12;

/** 丸の凡例の見本の塗り（CSS の`background`）: 一辺1の正方形の SVG の中身を、見本の大きさへ縮めて置く。 */
function circleSwatch(body: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1">${body}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") center / 100% 100% no-repeat`;
}

/** 種類を描く絵ごとの、凡例の見本（地図と同じ色と形）。 */
export const REFERENCE_MARK_SWATCH: Readonly<
  Record<ReferenceMark, { readonly pattern: string } & ({ readonly line: true } | { readonly diameterPx: number })>
> = (() => {
  const color = palette.semantic.regulation_reference;
  const stroke = REFERENCE.ringWidthPx / (REFERENCE.turnRadiusPx * 2);
  return {
    stripe: { line: true, pattern: PATTERNS.swatches.stripe },
    band: { line: true, pattern: PATTERNS.swatches.band },
    stop: {
      diameterPx: REFERENCE.stopRadiusPx * 2,
      pattern: circleSwatch(`<circle cx="0.5" cy="0.5" r="0.5" fill="${color}"/>`),
    },
    turn: {
      diameterPx: REFERENCE.turnRadiusPx * 2,
      pattern: circleSwatch(
        `<circle cx="0.5" cy="0.5" r="${0.5 - stroke / 2}" fill="none" stroke="${color}" stroke-width="${stroke}"/>`,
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
  const stripeKinds = shownKindsOf("stripe", state.hiddenKeys);
  const bandKinds = shownKindsOf("band", state.hiddenKeys);
  const stopKinds = shownKindsOf("stop", state.hiddenKeys);
  const turnKinds = shownKindsOf("turn", state.hiddenKeys);
  const base = {
    tier: "restriction",
    source: REGULATION_REFERENCE_SOURCE_ID,
    sourceLayer: state.tiles.sourceLayer,
  } as const;
  // 縞・帯の中心を、道の縁（太さの半分）から間を空けた所へずらす。道の上に重なるルートの規制の縞・帯は道の太さで描くので、その外に出る。
  // ずらすのは区間の向きの左（負のずれ）: 上下線を分けて描いた道は左側通行の向きに引かれるので、左が外側になり、反対の車線に重ならない。
  const offsetFrom = (widthPx: number) => -(widthPx / 2 + REFERENCE.gapPx + REFERENCE.bandWidthPx / 2);
  const offset = state.roadWidth?.(offsetFrom) ?? offsetFrom(0);
  const pattern = (role: string, image: string, filter: FilterSpecification, shown: boolean): SceneLayerEntry => ({
    ...base,
    role,
    type: "line",
    paint: { "line-pattern": image, "line-width": REFERENCE.bandWidthPx, "line-offset": offset },
    filter,
    visible: state.shown && shown,
  });
  const oneWay = (value: string) => kindFilter(bandKinds, ["==", ["get", LEGAL.oneWayProperty], value]);
  const layers: SceneLayerEntry[] = [
    pattern("stripe", PATTERNS.ids.stripe, kindFilter(stripeKinds), stripeKinds.length > 0),
    pattern("along", PATTERNS.ids.along, oneWay(LEGAL.oneWayAlong), bandKinds.length > 0),
    pattern("against", PATTERNS.ids.against, oneWay(LEGAL.oneWayAgainst), bandKinds.length > 0),
    {
      ...base,
      role: "stop",
      type: "circle",
      minzoom: DENSE_POINT_MIN_ZOOM,
      paint: { "circle-radius": REFERENCE.stopRadiusPx, "circle-color": color },
      filter: kindFilter(stopKinds),
      visible: state.shown && stopKinds.length > 0,
    },
    {
      ...base,
      role: "turn",
      type: "circle",
      minzoom: DENSE_POINT_MIN_ZOOM,
      paint: {
        "circle-radius": REFERENCE.turnRadiusPx,
        "circle-color": color,
        "circle-opacity": 0,
        "circle-stroke-color": color,
        "circle-stroke-width": REFERENCE.ringWidthPx,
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
      filter: kindFilter([...stripeKinds, ...bandKinds]),
      visible: state.shown && stripeKinds.length + bandKinds.length > 0,
      hitTargets: [REGULATION_REFERENCE_HIT_TARGET],
    },
    {
      ...base,
      role: "mark-hit",
      type: "circle",
      minzoom: DENSE_POINT_MIN_ZOOM,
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
          minzoom: ROAD_TILE_MIN_ZOOM,
          maxzoom: ROAD_TILE_MAX_ZOOM,
          attribution: state.tiles.attribution,
        },
        tiles: state.tiles.urls,
      },
    ],
    layers: layers.map((layer) => ({ ...layer, role: `${REFERENCE.layerId}-${layer.role}` })),
    images: PATTERNS.images,
  };
});
