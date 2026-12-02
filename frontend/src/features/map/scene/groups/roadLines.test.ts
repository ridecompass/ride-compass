// @vitest-environment node
/** 道の線の層と道路タブの段の線が、backendが路面タイルに焼く層の値（地物のプロパティ）から1本の道をどう描くか（色・濃淡・
 * データなしの破線・道路タブの段の色・凡例で隠した行）。いつ段を塗るか（道路タブを出していて「地図で見る」がONの間）は `app/page.test.tsx` が見る。
 * 式はMapLibreと同じ評価器で評価する。値の決め方（区分の条件）は backend の `test_road_classes.py` が見る。 */
import { describe, expect, it } from "vitest";

import { LEGEND_NO_DATA_KEY } from "@/lib/mapDisplay/mapColorLegend";
import { ROAD_OTHER_KEY } from "@/lib/mapDisplay/roadTracks";
import { evaluateExpression as evaluate, matchesFilter } from "@/testing/mapExpressions";
import { avoidanceChoiceOf, type AvoidanceChoice } from "@/lib/roadAvoidance";
import { AVOIDANCE_LEVELS, avoidanceRow, roadClass, roadClassCatalog, roadMapLayer } from "@/testing/clientConfig";
import { mapDisplay } from "@/types/generated/mapDisplay";
import palette from "@/types/generated/palette.json";

import { ROAD_AVOIDANCE_ROLE, roadLineGroup, type RoadLineState } from "./roadLines";

const LAYER = roadMapLayer("surface", { has_no_data: true, classes: [roadClass("paved", { color: "#123456" })] });

function build(state: Partial<RoadLineState>) {
  return roadLineGroup.build({
    layers: [LAYER],
    tiles: { urls: ["https://example.test/{z}/{x}/{y}"], sourceLayer: "road", minZoom: 10, maxZoom: 14 },
    visible: { surface: true },
    hiddenKeys: {},
    avoidance: { levels: [], rows: [] },
    avoidanceShown: false,
    inspectedShape: null,
    legalShown: false,
    basemapRoadWidth: null,
    ...state,
  });
}

function linesOf(hidden: readonly string[] = []) {
  const built = build({ hiddenKeys: { surface: hidden } }).layers;
  const layer = (role: string) => built.find((candidate) => candidate.role === role)!;
  return { solid: layer("surface"), dashed: layer("surface-no-data") };
}

/** 層の値ごとの、その道のタイルのプロパティ（区分の外の道は層の値を持たない）。 */
const ROADS = [
  { row: "paved", properties: { surface: "paved" } },
  { row: ROAD_OTHER_KEY, properties: {} },
  { row: LEGEND_NO_DATA_KEY, properties: { surface: mapDisplay.road.noDataValue } },
];

/** 道がどの線で何色・どの濃さに描かれるか（絞り込みで落ちる・線を出していない道は描かれない）。 */
function drawn(lines: ReturnType<typeof linesOf>, properties: Record<string, unknown>) {
  const { solid, dashed } = lines;
  return {
    solid: matchesFilter(solid.filter, properties)
      ? {
          color: evaluate(solid.paint["line-color"], properties),
          opacity: evaluate(solid.paint["line-opacity"], properties),
        }
      : null,
    dashed: dashed.visible && matchesFilter(dashed.filter, properties),
  };
}

describe("層の値から描く線", () => {
  it.each([
    { row: "paved", solid: { color: "#123456", opacity: mapDisplay.road.knownOpacity }, dashed: false },
    {
      row: ROAD_OTHER_KEY,
      solid: { color: palette.semantic.no_data, opacity: mapDisplay.road.unknownOpacity },
      dashed: false,
    },
    { row: LEGEND_NO_DATA_KEY, solid: null, dashed: true },
  ])("$row の道", ({ row, solid, dashed }) => {
    const road = ROADS.find((candidate) => candidate.row === row);
    expect(drawn(linesOf(), road?.properties ?? {})).toEqual({ solid, dashed });
  });
});

// 凡例に出す行はどれも、チェックを外すとその行の道だけが地図から消える。
describe("凡例で隠した行", () => {
  it.each(ROADS.map(({ row }) => row))("「%s」を隠すと、その行の道だけが消える", (hiddenRow) => {
    const lines = linesOf([hiddenRow]);
    for (const { row, properties } of ROADS) {
      const { solid, dashed } = drawn(lines, properties);
      expect(solid !== null || dashed, row).toBe(row !== hiddenRow);
    }
  });
});

describe("道路タブの段", () => {
  const avoidance = roadClassCatalog({
    avoidance: {
      levels: AVOIDANCE_LEVELS,
      rows: [
        // 選べない行（自転車が通れない道）。タイルのプロパティとその値は配られたまま読む。
        avoidanceRow("fixed.closed", "fixed", { default: "exclude", selectable: false }),
        avoidanceRow("surface.gravel", "surface"),
        avoidanceRow("surface.dirt", "surface"),
        avoidanceRow("highway.trunk", "highway", { default: "avoid" }),
      ],
    },
  }).avoidance;
  // 好む道・好む道かつ避ける道・通らない道かつ避ける道・選べない行の道かつ好む道・どの行にも当たらない道。
  const roads = [
    { surface: "gravel" },
    { surface: "gravel", highway: "trunk" },
    { surface: "dirt", highway: "trunk" },
    { surface: "gravel", fixed: "closed" },
    {},
  ];

  /** 道ごとに段の線が塗る色（描かない道は null）。線を出していなければ null。 */
  function paintedColors(choice: AvoidanceChoice, shown = true) {
    const built = build({
      layers: [LAYER, roadMapLayer("highway")],
      avoidance: choice,
      avoidanceShown: shown,
      basemapRoadWidth: () => ["literal", 1],
    });
    const layer = built.layers.find((candidate) => candidate.role === ROAD_AVOIDANCE_ROLE);
    if (layer?.visible !== true) return null;
    return roads.map((properties) =>
      matchesFilter(layer.filter, properties) ? evaluate(layer.paint["line-color"], properties) : null,
    );
  }

  const colorOf = (key: string, theme: "light" | "dark" = "light") => {
    const level = AVOIDANCE_LEVELS.find((candidate) => candidate.key === key)!;
    return theme === "dark" ? level.color_on_dark : level.color;
  };

  it("道路タブの段（選んでいなければ既定）のうち後ろの段の色で、地の明るさに合わせて塗り、選べない行（法律で通れない道。縞が示す）とどの行にも当たらない道（色の無い段）は描かず、見ていなければ線を出さない", () => {
    const chosen = { "surface.gravel": "prefer", "surface.dirt": "exclude", "fixed.closed": "pass" } as const;
    for (const theme of ["light", "dark"] as const) {
      const [prefer, avoid, exclude] = (["prefer", "avoid", "exclude"] as const).map((key) => colorOf(key, theme));
      expect(paintedColors(avoidanceChoiceOf(avoidance, chosen, theme)), theme).toEqual([
        prefer,
        avoid,
        exclude,
        prefer,
        null,
      ]);
    }
    expect(paintedColors({ levels: [], rows: [] })).toEqual([null, null, null, null, null]);
    expect(paintedColors(avoidanceChoiceOf(avoidance, chosen, "light"), false)).toBeNull();
  });
});

describe("自転車の通行規制", () => {
  const LEGAL = mapDisplay.legalRestriction;
  const roles = ["stripe", "along", "against", "slow"].map((part) => `${LEGAL.layerId}-${part}`);
  // 0次ハードフィルタの道・道の向きにだけ走れる道・逆向きにだけ走れる道・徐行の道・どれでもない道。
  const roads = [
    { [LEGAL.hardFilterProperty]: "no_bicycle" },
    { [LEGAL.oneWayProperty]: LEGAL.oneWayAlong },
    { [LEGAL.oneWayProperty]: LEGAL.oneWayAgainst },
    { [LEGAL.slowZoneProperty]: "pedestrian_road" },
    {},
  ];

  /** 縞・道の向きの帯・逆向きの帯・徐行の帯の層ごとに、描く道の添字。出ていない層は null。 */
  function drawn(state: Partial<RoadLineState>) {
    const built = build({ legalShown: true, basemapRoadWidth: () => ["literal", 1], ...state });
    return roles.map((role) => {
      const layer = built.layers.find((candidate) => candidate.role === role)!;
      return layer.visible
        ? roads.flatMap((properties, index) => (matchesFilter(layer.filter, properties) ? [index] : []))
        : null;
    });
  }

  it("通行禁止の道に縞を、一方通行の道に走れる向きの帯を、徐行の道に徐行の帯を、それぞれ1つの層で描く", () => {
    expect(drawn({})).toEqual([[0], [1], [2], [3]]);
  });

  it("層を切っている間は描かず、背景の地図の道の太さが分からない間も描く（縞は安全の印なので消さない）", () => {
    expect(drawn({ legalShown: false })).toEqual([null, null, null, null]);
    expect(drawn({ basemapRoadWidth: null })).toEqual([[0], [1], [2], [3]]);
  });

  it("曲がる所の標識は標識の点にだけ、通れる向きの組の絵を、入る向きに回して描く", () => {
    const built = build({ legalShown: true });
    const sign = built.layers.find((layer) => layer.role === `${LEGAL.layerId}-turn`)!;
    const images = new Set(built.images?.map((image) => image.id));
    // backend が焼く組は、左・直進・右の文字をこの並びで空でない部分ごとにつないだもの。
    const combos = ["l", "s", "r", "ls", "lr", "sr", "lsr"];
    const points = combos.map((combo) => ({ [LEGAL.turnSignProperty]: combo, [LEGAL.turnSignBearingProperty]: 90 }));

    expect(points.map((properties) => images.has(evaluate(sign.layout!["icon-image"], properties) as string))).toEqual(
      combos.map(() => true),
    );
    expect(evaluate(sign.layout!["icon-rotate"], points[0]!)).toBe(90);
    expect([...roads, points[0]!].map((properties) => matchesFilter(sign.filter, properties, 1))).toEqual([
      ...roads.map(() => false),
      true,
    ]);
    expect([
      sign.visible,
      build({ legalShown: false }).layers.find((layer) => layer.role === sign.role)!.visible,
    ]).toEqual([true, false]);
  });
});
