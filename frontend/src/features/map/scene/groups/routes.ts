/** ルート（候補の参考線・選択中候補・区間の色分け・選んだ区間とルート編集で囲む区間の縁取り・進行方向の矢印）。
 *
 * **重なりはこのファイルの宣言の並びだけが決める**（背面→前面）。押したときに拾う対象は
 * 見た目の線とは別の透明な線が持つ——見た目の太さと、指で押せる幅を別々に決めるため。
 */
import { mapDisplay } from "@/types/generated/mapDisplay";
import palette from "@/types/generated/palette.json";
import type { SemanticColors } from "@/lib/mapTheme";
import type { ExpressionSpecification } from "maplibre-gl";

import { createRouteArrowIcon, ROUTE_ARROW_ICON_ID } from "@/features/map/layers/routeArrowIcon";
import type { MapSceneImage } from "@/features/map/scene/mapScene";
import type { SceneGroup, SceneLayerEntry } from "@/features/map/scene/mapSceneGroups";
import { avoidanceRailPaint, noDataDashExpression, zoomScaleExpression } from "@/features/map/scene/sceneBuilders";
import {
  ROUTE_SEGMENT_AVOIDED_PROPERTY,
  ROUTE_SEGMENT_FADED_PROPERTY,
  ROUTE_SEGMENT_INDEX_PROPERTY,
  ROUTE_SEGMENT_PREFERRED_PROPERTY,
  ROUTE_SOURCE as SOURCE,
  routeSourceEntries,
  type RouteLine,
  type RoutePath,
  type RouteShape,
} from "./routeSources";

/** 見た目の値は源泉が配る（`backend/app/domain/map_display.py`）。ここは受け取って塗るだけ。 */
const ROUTE = mapDisplay.route;

/** 指の接地面。**見た目の線がどれだけ細くても押せる幅にする**ので、線の太さからは導けない
 * ——媒体（指の大きさ）が決める値で、配信側は知らない。 */
export const HIT_WIDTH_PX = 24;

const SEGMENT_OPACITY: ExpressionSpecification = [
  "case",
  ["==", ["get", ROUTE_SEGMENT_FADED_PROPERTY], true],
  ROUTE.opacities.travelled,
  1,
];

/** ルートの線を進む向きの左へずらす量（負が左）。往復で行きと帰りが同じ道を通る所でも2本の縁取りが接して並び、
 * 後に描く帰りが走り終えて薄めた行きを覆わない。左側通行と同じ側に並ぶので、どちらが行きかも読める。
 * 線・ハロー・当たり判定・矢印を同じだけずらし、見た目の線と押せる所と向きの印を揃える。 */
const ROUTE_OFFSET_PX = -ROUTE.casingWidthsPx.detail / 2;

const HIT_PAINT = { "line-color": palette.semantic.hit, "line-opacity": 0, "line-width": HIT_WIDTH_PX } as const;

/** 好む・避けるの区間の両脇の線を、区間の線の中心から離す量。縁取りの外へ間隔だけ出す。 */
const RAIL_OFFSET_PX = ROUTE.casingWidthsPx.detail / 2 + mapDisplay.avoidanceRail.gapPx;
/** 選んだ区間の帯の端。ほかの区間の線より手前にあるので、丸く伸ばすと隣の区間の色を覆う。 */
const SECTION_ENDS = { "line-cap": "butt", "line-join": "round" } as const;

export const ROUTE_HIT_TARGET_SEGMENT = "routeSegment";
export const ROUTE_HIT_TARGET_CANDIDATE = "routeCandidate";
export const ROUTE_HIT_TARGET_EDIT_OPTION = "routeEditOption";

export type RouteState = {
  readonly candidates: readonly RouteLine[];
  readonly selectedRouteId: string | null;
  /** 区間の形と、線を塗る値・薄めるか。 */
  readonly segments: readonly RouteShape[];
  /** 区間の色。段の切り方・配色は費用の軸の一覧が決めるため、出来上がった式のまま受け取る。 */
  readonly segmentColor: string | ExpressionSpecification;
  /** 値が無い区間で真になる式。その区間を破線にする。値という考えを持たない塗り方（レンズ「なし」）では無い。 */
  readonly segmentNoData?: ExpressionSpecification;
  /** ルート編集の、押して選べる候補。編集していなければnull。 */
  readonly edit: { readonly options: readonly RouteLine[] } | null;
  /** 選んだ区間の色で囲む区間。 */
  readonly ringed: readonly RoutePath[];
  /** 選んだ区間の形と、それを描く`segments`の地物の区間の番号。選んでいなければnull。 */
  readonly selectedSection: { readonly path: RoutePath; readonly indices: readonly number[] } | null;
  /** 線を塗る役割の色。地図の地の明るさに合う組。 */
  readonly semantic: SemanticColors;
};

/** 進行方向の矢印の絵。色を持たないシルエットで、色はレイヤーが決める。 */
export const ROUTE_ARROW_IMAGE: MapSceneImage = {
  id: ROUTE_ARROW_ICON_ID,
  draw: () => ({ data: createRouteArrowIcon(), options: { sdf: true } }),
};

/** 線に沿って進む向きの矢印を置く配置。衝突判定を無効にする——有効にすると、同じ位置の2層のうち後ろが丸ごと落ちる。 */
export const ROUTE_ARROW_LAYOUT = {
  "icon-image": ROUTE_ARROW_IMAGE.id,
  "symbol-placement": "line",
  "symbol-spacing": ROUTE.arrowSpacingPx,
  "icon-allow-overlap": true,
  "icon-ignore-placement": true,
} as const;

export const routeGroup: SceneGroup<RouteState> = (state) => {
  const arrowLayer = (role: string, scale: number, color: string, opacity: number): SceneLayerEntry => ({
    role,
    tier: "route",
    source: SOURCE.selected,
    type: "symbol",
    visible: true,
    layout: {
      ...ROUTE_ARROW_LAYOUT,
      "icon-size": zoomScaleExpression(scale, ROUTE.arrowSizeByZoom),
      // 矢印の絵は右が進む向きで、線に沿って回ると上（負）が進む向きの左になる。ずらしは大きさ倍されるので、大きさで割る。
      "icon-offset": [
        "interpolate",
        ["linear"],
        ["zoom"],
        ...ROUTE.arrowSizeByZoom.flatMap(([zoom, factor]) => [
          zoom,
          ["literal", [0, ROUTE_OFFSET_PX / (scale * factor)]],
        ]),
      ],
    },
    paint: { "icon-color": color, "icon-opacity": opacity },
  });

  const selected = state.candidates.find((candidate) => candidate.routeId === state.selectedRouteId) ?? null;
  // 区間を描いている候補は参考線から外す——同じ線を2本重ねると、上の色分け線の下から
  // 単色の線がはみ出す。
  const detailed = state.segments.length > 0 ? selected : null;
  const references = state.candidates.filter((candidate) => candidate !== detailed);

  const sources = routeSourceEntries({
    references,
    selected,
    segments: state.segments,
    editOptions: state.edit?.options ?? [],
    ringed: state.ringed,
    selectedSection: state.selectedSection?.path ?? null,
  });

  /** ルートの線。どれも進む向きの左へ同じだけずらす。 */
  const lineLayer = (
    role: string,
    source: SceneLayerEntry["source"],
    paint: SceneLayerEntry["paint"],
    extra: Partial<SceneLayerEntry> = {},
  ): SceneLayerEntry => ({
    role,
    tier: "route",
    source,
    type: "line",
    visible: true,
    paint: { ...paint, "line-offset": ROUTE_OFFSET_PX },
    ...extra,
  });
  const hitLayer = (role: string, source: SceneLayerEntry["source"], target: string): SceneLayerEntry =>
    lineLayer(role, source, HIT_PAINT, { hitTargets: [target] });
  /** 区間の縁取り・色分けの線と、好む・避けるにした道の区分を通った区間の両脇の線。`only`を渡すと、それが真の区間だけを描く。 */
  const segmentLayers = (
    roles: { casing: string; line: string; preferredRail: string; avoidedRail: string },
    only?: ExpressionSpecification,
  ): SceneLayerEntry[] => {
    const narrow = (filter: ExpressionSpecification): ExpressionSpecification =>
      only === undefined ? filter : ["all", only, filter];
    const filtered = only === undefined ? {} : { filter: only };
    /** 区間の線の地物の真偽`property`が立つ区間の両脇の線。 */
    const railLayer = (role: string, property: string, color: string, dashed: boolean): SceneLayerEntry =>
      lineLayer(
        role,
        SOURCE.segments,
        { ...avoidanceRailPaint(color, dashed, RAIL_OFFSET_PX), "line-opacity": SEGMENT_OPACITY },
        { filter: narrow(["==", ["get", property], true]) },
      );
    return [
      lineLayer(
        roles.casing,
        SOURCE.segments,
        {
          "line-color": state.semantic.route_casing,
          "line-width": ROUTE.casingWidthsPx.detail,
          "line-opacity": SEGMENT_OPACITY,
        },
        filtered,
      ),
      lineLayer(
        roles.line,
        SOURCE.segments,
        {
          "line-color": state.segmentColor,
          "line-width": ROUTE.lineWidthsPx.detail,
          "line-opacity": SEGMENT_OPACITY,
          ...(state.segmentNoData === undefined ? {} : { "line-dasharray": noDataDashExpression(state.segmentNoData) }),
        },
        filtered,
      ),
      // 選んだ区間の帯（太い紫の線）と形で見分ける。
      railLayer(roles.preferredRail, ROUTE_SEGMENT_PREFERRED_PROPERTY, state.semantic.avoidance_preferred, false),
      railLayer(roles.avoidedRail, ROUTE_SEGMENT_AVOIDED_PROPERTY, state.semantic.avoidance_avoided, true),
    ];
  };
  const sectionShown = state.selectedSection !== null;
  /** 区間を囲む帯と、その外の白い縁。帯は不透明にする——半透明の帯だけでは、下に透ける道の色分けの紫・青の線に紛れる。 */
  const ringLayers = (roles: { edge: string; band: string }, source: SceneLayerEntry["source"], visible: boolean) => [
    lineLayer(
      roles.edge,
      source,
      { "line-color": state.semantic.selected_section_edge, "line-width": ROUTE.lineWidthsPx.selectedSectionEdge },
      { visible, layout: SECTION_ENDS },
    ),
    lineLayer(
      roles.band,
      source,
      { "line-color": state.semantic.selected_section, "line-width": ROUTE.lineWidthsPx.selectedSection },
      { visible, layout: SECTION_ENDS },
    ),
  ];

  // 背面から前面。
  const layers: readonly SceneLayerEntry[] = [
    lineLayer(
      "selectedHalo",
      SOURCE.selected,
      {
        "line-color": state.semantic.route_selected_halo,
        "line-width": ROUTE.lineWidthsPx.selectedHalo,
        "line-opacity": ROUTE.opacities.selectedHalo,
      },
      // 編集の間は、薄めた道まで選んでいる道に見えないよう敷かない。
      { visible: state.edit === null },
    ),
    lineLayer("candidateLine", SOURCE.candidates, {
      "line-color": state.semantic.route_candidate,
      "line-width": ROUTE.lineWidthsPx.candidate,
      "line-opacity": ROUTE.opacities.candidate,
    }),
    // 候補の線の当たり判定は、区間の当たり判定より後ろ——重なった所は選んでいるルートの区間を選ぶ。
    hitLayer("candidateHit", SOURCE.candidates, ROUTE_HIT_TARGET_CANDIDATE),
    // 囲む区間は、薄めた線も含めて区間の線の色を隠さないよう、区間の線の後ろに敷く。
    ...ringLayers({ edge: "ringedEdge", band: "ringed" }, SOURCE.ringed, state.ringed.length > 0),
    ...segmentLayers({
      casing: "detailCasing",
      line: "detailLine",
      preferredRail: "preferredRail",
      avoidedRail: "avoidedRail",
    }),
    // 選んだ区間は、帯と白い縁を敷いてから区間の線を描き直し、ほかのルートの線より手前に出す——後ろに敷くと、同じ道を
    // 折り返す所で隣に並ぶ帰りの線が帯を覆う。
    ...ringLayers({ edge: "selectedSectionEdge", band: "selectedSection" }, SOURCE.selectedSection, sectionShown),
    ...segmentLayers(
      {
        casing: "selectedSectionCasing",
        line: "selectedSectionLine",
        preferredRail: "selectedSectionPreferredRail",
        avoidedRail: "selectedSectionAvoidedRail",
      },
      ["in", ["get", ROUTE_SEGMENT_INDEX_PROPERTY], ["literal", [...(state.selectedSection?.indices ?? [])]]],
    ).map((layer) => ({ ...layer, visible: sectionShown })),
    hitLayer("detailHit", SOURCE.segments, ROUTE_HIT_TARGET_SEGMENT),
    // 編集の候補の当たり判定は、見せているルートの全体を覆う区間の当たり判定より前面に置く。
    hitLayer("editOptionHit", SOURCE.editOptions, ROUTE_HIT_TARGET_EDIT_OPTION),
    arrowLayer("arrowHalo", ROUTE.arrowHaloScale, state.semantic.route_arrow_halo, ROUTE.opacities.arrowHalo),
    arrowLayer("arrow", 1, state.semantic.route_arrow, 1),
  ];

  return { sources, layers, images: [ROUTE_ARROW_IMAGE] };
};
