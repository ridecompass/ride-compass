// @vitest-environment node
/** 道の線の層と道の区分ごとの避け方の線が、backendが路面タイルに焼く層の値（地物のプロパティ）から1本の道をどう描くか（色・濃淡・
 * データなしの破線・避け方の色・凡例で隠した行・線の太さと横位置）。どの行を塗るか（出している層と凡例のチェック）は、塗る行の絞り込みをここで、「避け方の色で表示」の操作を `app/page.test.tsx` で見る。
 * 式はMapLibreと同じ評価器で評価する。値の決め方（区分の条件）は backend の `test_road_classes.py` が見る。 */
import { describe, expect, it } from "vitest";

import { LEGEND_NO_DATA_KEY } from "@/lib/mapDisplay/mapColorLegend";
import { ROAD_OTHER_KEY } from "@/lib/mapDisplay/roadTracks";
import { evaluateExpression as evaluate, matchesFilter } from "@/testing/mapExpressions";
import { semanticColorsOn } from "@/lib/mapTheme";
import { avoidanceChoiceOf, type AvoidanceChoice } from "@/lib/roadAvoidance";
import { AVOIDANCE_LEVELS, avoidanceRow, roadClass, roadClassCatalog, roadMapLayer } from "@/testing/clientConfig";
import { mapDisplay } from "@/types/generated/mapDisplay";
import palette from "@/types/generated/palette.json";
import roadAvoidanceExpectations from "@/types/generated/road-avoidance-expectations.json";

import { ROAD_AVOIDANCE_ROLE, roadLineGroup, shownRoadTracksOf, type RoadLineState } from "./roadLines";

const LAYER = roadMapLayer("surface", { has_no_data: true, classes: [roadClass("paved", { color: "#123456" })] });

function build(state: Partial<RoadLineState>) {
  return roadLineGroup.build({
    layers: [LAYER],
    tiles: { urls: ["https://example.test/{z}/{x}/{y}"], sourceLayer: "road", minZoom: 10, maxZoom: 14 },
    visible: { surface: true },
    hiddenKeys: {},
    avoidance: { levels: [], rows: [] },
    byAvoidance: false,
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

// 背景の地図の太さは幹線を8px、ほかを2pxで描くとする。
const BASEMAP_WIDTH_PX: Record<string, number> = { trunk: 8, residential: 2 };
const basemapRoadWidth = (shape: (widthPx: number) => unknown = (widthPx) => widthPx) =>
  ["match", ["get", "highway"], "trunk", shape(8), shape(2)] as never;

describe("線の太さと横位置", () => {
  /** 道ごとに、出ている層の線が占める横の範囲（左端と右端、px）。 */
  function spans(highway: string) {
    const built = build({
      layers: [LAYER, roadMapLayer("highway")],
      visible: { surface: true, highway: true },
      basemapRoadWidth,
    });
    return ["surface", "highway"].map((role) => {
      const paint = built.layers.find((layer) => layer.role === role)!.paint;
      const width = evaluate(paint["line-width"], { highway }) as number;
      const offset = evaluate(paint["line-offset"], { highway }) as number;
      return [offset - width / 2, offset + width / 2];
    });
  }

  it.each(Object.keys(BASEMAP_WIDTH_PX))(
    "%s の道は、出ている層の線が重ならずに背景の地図の道の幅を分け合う",
    (highway) => {
      const [left, right] = spans(highway);
      expect(left![1]).toBeCloseTo(right![0]!);
      expect(left![0]).toBeCloseTo(-BASEMAP_WIDTH_PX[highway]! / 2);
      expect(right![1]).toBeCloseTo(BASEMAP_WIDTH_PX[highway]! / 2);
    },
  );
});

describe("道の区分ごとの避け方の段", () => {
  const avoidance = roadClassCatalog({
    avoidance: {
      levels: AVOIDANCE_LEVELS,
      rows: [
        // 選べない行（自転車が通れない道）。タイルのプロパティとその値は配られたまま読む。
        avoidanceRow("fixed", "closed", { default: "exclude", selectable: false }),
        avoidanceRow("surface", "gravel"),
        avoidanceRow("surface", "dirt"),
        avoidanceRow("highway", "trunk", { default: "avoid" }),
      ],
    },
  }).avoidance;
  // 全部の行を塗る形。
  const SHOWN = () => true;
  // 好む道・好む道かつ避ける道・選べない行（通らない）の道かつ好む道・どの行にも当たらない道・避ける道・好む区分と通らない区分の
  // 両方に当たる道。層をまたぐ段の組み方は、下の「backend が出す段の組み方の表」が見る。
  const roads = [
    { surface: "gravel" },
    { surface: "gravel", highway: "trunk" },
    { surface: "gravel", fixed: "closed" },
    {},
    { highway: "trunk" },
    { surface: "dirt;gravel" },
  ];

  /** 道ごとに段の線が塗る色（描かない道は null）。線を出していなければ null。 */
  function paintedColors(choice: AvoidanceChoice) {
    const built = build({
      layers: [LAYER, roadMapLayer("highway")],
      avoidance: choice,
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

  it("道の区分ごとの避け方の段（選んでいなければ既定。選べない行＝いつも通れない道も数える）を費用と同じに組んだ段（通らないは必ず効く）の色で、地の明るさに合わせて塗り、色の無い段の道は灰で塗り、どの行にも当たらない道は描かず、見ていなければ線を出さない", () => {
    const chosen = { "surface.gravel": "prefer", "surface.dirt": "exclude", "fixed.closed": "pass" } as const;
    const unset = palette.semantic.road_avoidance_unset;
    for (const theme of ["light", "dark"] as const) {
      const [prefer, exclude, avoid] = (["prefer", "exclude", "avoid"] as const).map((key) => colorOf(key, theme));
      // 砂利を好み幹線をなるべく避ける道は、打ち消し合って通る。
      expect(paintedColors(avoidanceChoiceOf(avoidance, chosen, theme, SHOWN)), theme).toEqual([
        prefer,
        semanticColorsOn(theme).road_avoidance_unset,
        exclude,
        null,
        avoid,
        exclude,
      ]);
    }
    expect(paintedColors(avoidanceChoiceOf(avoidance, { "surface.gravel": "pass" }, "light", SHOWN))?.[0]).toBe(unset);
    expect(paintedColors({ levels: [], rows: [] })).toBeNull();
    // 塗る行に当たる道だけを塗り、色は塗らない行も組んだ段（砂利だけなら、幹線だけの道は描かず、砂利と幹線の道は通るの灰）。
    expect(paintedColors(avoidanceChoiceOf(avoidance, chosen, "light", (row) => row.key === "surface.gravel"))).toEqual(
      [colorOf("prefer"), unset, colorOf("exclude"), null, null, colorOf("exclude")],
    );
    expect(paintedColors(avoidanceChoiceOf(avoidance, chosen, "light", () => false))).toBeNull();
  });
});

describe("backend が出す段の組み方の表", () => {
  // 表の全行で、地図の道の色が backend が組んだ段（探索の倍率の段）の色になる（testing-frontend.md「パターン11」）。強さと段の数は
  // 表を作った backend の値で、色はこの足場の色。食い違うと、地図の色と、ルートが避けた・好んだ道とが違う。
  // 較正値の組ごとの行（同じ強さの段がある組を含む）。
  const cases = roadAvoidanceExpectations.tables.flatMap((table) => {
    const levels = AVOIDANCE_LEVELS.map((level) => {
      const { strength, step } = table.levels.find((candidate) => candidate.key === level.key)!;
      return { ...level, strength, step };
    });
    return table.rows.map((row) => [JSON.stringify(row.levels), levels, row] as const);
  });

  it("表は空でない", () => {
    expect(cases.length).toBeGreaterThan(0);
  });

  it.each(cases)("%s", (_name, levels, row) => {
    const rowLevels = row.levels as unknown as Record<string, (typeof AVOIDANCE_LEVELS)[number]["key"]>;
    const choice = avoidanceChoiceOf(
      roadClassCatalog({
        avoidance: {
          levels,
          rows: Object.keys(rowLevels).map((key) =>
            avoidanceRow(key.slice(0, key.indexOf(".")), key.slice(key.indexOf(".") + 1)),
          ),
        },
      }).avoidance,
      rowLevels,
      "light",
      () => true,
    );
    const layer = build({
      layers: Object.keys(row.road).map((section) => roadMapLayer(section)),
      avoidance: choice,
      basemapRoadWidth: () => ["literal", 1],
    }).layers.find((candidate) => candidate.role === ROAD_AVOIDANCE_ROLE)!;
    expect(matchesFilter(layer.filter, row.road)).toBe(true);
    expect(evaluate(layer.paint["line-color"], row.road)).toBe(
      choice.levels.find((level) => level.key === row.level)!.color,
    );
  });
});

describe("2つ以上の区分に当たる道", () => {
  const layer = roadMapLayer("surface", {
    classes: [roadClass("paved", { color: "#111111" }), roadClass("gravel", { color: "#222222" })],
  });
  const properties = { surface: "gravel;paved" };
  const choice = avoidanceChoiceOf(
    roadClassCatalog({
      avoidance: {
        levels: AVOIDANCE_LEVELS,
        rows: [avoidanceRow("surface", "paved"), avoidanceRow("surface", "gravel")],
      },
    }).avoidance,
    { "surface.gravel": "avoid" },
    "light",
  );

  function colorOf(avoidance: AvoidanceChoice, hidden: readonly string[] = []) {
    const solid = build({ layers: [layer], avoidance, hiddenKeys: { surface: hidden } }).layers.find(
      (candidate) => candidate.role === "surface",
    )!;
    return matchesFilter(solid.filter, properties) ? evaluate(solid.paint["line-color"], properties) : null;
  }

  it("今の避け方の段で一番強い区分（同じ強さなら管理データの並びで先）の色と凡例の行で描き、押した道には全部の区分の行を強い順に出す", () => {
    expect(colorOf({ levels: [], rows: [] })).toBe("#111111");
    expect(colorOf(choice)).toBe("#222222");
    expect(colorOf(choice, ["gravel"])).toBeNull();
    expect(colorOf(choice, ["paved"])).toBe("#222222");
    // 強さは画面の設定が配る段の強さの順位: 好むは少し好むより強い（並びは倍率の順で、少し好むが後ろ）。backend の避け方と同じ区分が決める。
    const preferring = avoidanceChoiceOf(
      roadClassCatalog({
        avoidance: {
          levels: AVOIDANCE_LEVELS,
          rows: [avoidanceRow("surface", "paved"), avoidanceRow("surface", "gravel")],
        },
      }).avoidance,
      { "surface.paved": "prefer", "surface.gravel": "slight_prefer" },
      "light",
    );
    expect(colorOf(preferring)).toBe("#111111");
    // 配られた強さが同じ段は、管理データの並びで先の区分（倍率が違っても、強さの順位だけで決める）。
    const levelsOf = (avoidStrength: number) =>
      AVOIDANCE_LEVELS.map((level) => (level.key === "avoid" ? { ...level, strength: avoidStrength } : level));
    const avoidingOf = (avoidStrength: number) =>
      avoidanceChoiceOf(
        roadClassCatalog({
          avoidance: {
            levels: levelsOf(avoidStrength),
            rows: [avoidanceRow("surface", "paved"), avoidanceRow("surface", "gravel")],
          },
        }).avoidance,
        { "surface.paved": "slight_avoid", "surface.gravel": "avoid" },
        "light",
      );
    expect(colorOf(avoidingOf(4))).toBe("#222222");
    expect(colorOf(avoidingOf(3))).toBe("#111111");
    expect(shownRoadTracksOf(properties, [layer], { surface: true }, choice).map(({ key }) => key)).toEqual([
      "gravel",
      "paved",
    ]);
  });
});
