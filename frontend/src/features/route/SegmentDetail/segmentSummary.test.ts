// @vitest-environment node
/**
 * `features/route/SegmentDetail/segmentSummary.ts`——区間の小窓の「道路」のタブの行のうち、行の数の上限を掛けるときに、好む・避けるにした道の行を残すことと、
 * 切った道の数を残りとして返すこと（返さないと、上限を超えた道が件数も出ずに小窓から消える）。
 *
 * ここで見ないもの: 割合・略名・周りの様子を画面に出すこと → `app/page.segmentPopup.test.tsx`。
 */
import { describe, expect, it } from "vitest";

import { profileLayers } from "@/features/route/RouteProfile/profileLayers";
import { POPUP_ROWS_MAX } from "@/lib/regulationRows";
import { avoidanceRow, roadClass, roadMapLayer } from "@/testing/clientConfig";
import { makeRouteSegment } from "@/testing/routeFixtures";

import { segmentRoadRows } from "./segmentSummary";

// 小窓の上限を超える行の数は、層に2行ずつ並ぶ層の数で作る。
const CROWDED_LAYERS = Math.floor(POPUP_ROWS_MAX / 2) + 1;
// 道の線の層は画面の設定が配るので、テストが組む。どの層も区分を4つ持つ。
const ROAD_LAYERS = Array.from({ length: CROWDED_LAYERS }, (_, index) =>
  roadMapLayer(`layer${index}`, { classes: ["a", "b", "c", "d"].map((key) => roadClass(key)) }),
);
const LAYERS = profileLayers(ROAD_LAYERS, { levels: [], rows: [] });
const AVOIDANCE_ROWS = ROAD_LAYERS.flatMap((layer) =>
  layer.classes.map(({ key }) => avoidanceRow(`${layer.id}.${key}`, layer.id)),
);

/** 層ごとの区分の長さ（km）。 */
type Lengths = Record<string, Record<string, number>>;

function rowsOf(lengths: Lengths, avoided: string) {
  const segment = makeRouteSegment({
    road_classes: Object.fromEntries(
      Object.entries(lengths).map(([layer, kms]) => [
        layer,
        Object.entries(kms).map(([value, distance_km]) => ({ value, distance_km })),
      ]),
    ),
    avoidance_stretches: [{ row_key: avoided, level: "avoid", distance_km: 0.1, seconds: 30 }],
  });
  return segmentRoadRows(
    segment,
    LAYERS,
    AVOIDANCE_ROWS,
    ROAD_LAYERS.map((layer) => layer.id),
  );
}

describe("segmentRoadRows", () => {
  it.each<[string, Lengths, string]>([
    ["同じ層の区分が3つ以上あり、避ける道の割合が3番目", { layer0: { a: 0.4, b: 0.3, c: 0.2, d: 0.1 } }, "layer0.c"],
    [
      "避ける道の割合が1割に満たず、同じ層に割合で出る区分が2つある",
      { layer0: { a: 0.5, b: 0.47, c: 0.03 } },
      "layer0.c",
    ],
    [
      "層をまたいで道の行が小窓の上限を超え、避ける道が最後の層にある",
      Object.fromEntries(ROAD_LAYERS.map((layer) => [layer.id, { a: 0.6, b: 0.4 }])),
      `${ROAD_LAYERS[CROWDED_LAYERS - 1].id}.b`,
    ],
  ])("%s: 避けるにした道の行が出る", (_, lengths, avoided) => {
    expect(rowsOf(lengths, avoided).rows.find((row) => row.key === avoided)).toMatchObject({
      layer: avoided.split(".")[0],
      level: "avoid",
    });
  });

  it.each<[string, Lengths, number, number]>([
    ["どの上限も超えない", { layer0: { a: 0.6, b: 0.4 } }, 2, 0],
    // 避ける道（layer0.a）を足して層の上限を1つ超える。残りの数の行の分だけ、小窓の上限より少なく並べる。
    [
      "1つの層の行が層の上限を超える",
      { layer0: { b: 0.6, c: 0.4 }, layer1: { a: 0.5, b: 0.5 } },
      POPUP_ROWS_MAX - 1,
      2,
    ],
    [
      "層をまたいで道の行が小窓の上限を超える",
      Object.fromEntries(ROAD_LAYERS.map((layer) => [layer.id, { b: 0.6, c: 0.4 }])),
      POPUP_ROWS_MAX - 1,
      CROWDED_LAYERS * 2 + 1 - (POPUP_ROWS_MAX - 1),
    ],
  ])("%s: 並べた行と残りの数で、道を漏らさない", (_, lengths, shown, rest) => {
    expect(rowsOf(lengths, "layer0.a")).toMatchObject({ rows: { length: shown }, rest });
  });
});
