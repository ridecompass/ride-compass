// @vitest-environment node
import { describe, expect, it } from "vitest";

import { costAxisCatalog, costAxisEntry } from "@/testing/costAxes";
import { mapCatalogFor } from "@/testing/mapCatalog";
import { LEGEND_NO_DATA_KEY } from "@/lib/mapDisplay/mapColorLegend";
import { UNSELECTED_LENS_ID } from "@/lib/mapDisplay/routeStyleModes";

import { lensLegend } from "./lens";

// 軸の段を総合と違えておき、どのレンズの凡例を引いたかを段の数で見分ける。
const catalog = mapCatalogFor(costAxisCatalog(costAxisEntry("ascent", { lens: { thresholds: [5, 10, 20, 40] } })));
const total = catalog.lenses[0].lensId;

describe("lensLegend（レンズの凡例）", () => {
  it.each([
    ["選んだレンズは、ルートの前後とも、そのレンズの段と「データなし」", "ascent", false, "ascent"],
    ["選んだレンズは、ルートの後も同じ", "ascent", true, "ascent"],
    ["選んでいなければ、ルートの前は出さない", UNSELECTED_LENS_ID, false, null],
    ["選んでいなければ、ルートの後は総合の凡例（ルートの線を総合で塗る）", UNSELECTED_LENS_ID, true, "total"],
    ["無いレンズは、ルートの前は出さない", "missing", false, null],
    ["無いレンズは、ルートの後も出さない", "missing", true, null],
  ] as const)("%s", (_, lens, hasDetail, expected) => {
    const legend = lensLegend(lens, hasDetail, catalog);
    if (expected === null) {
      expect(legend).toEqual([]);
      return;
    }
    const painted = catalog.lenses.find((candidate) => candidate.lensId === (expected === "total" ? total : expected))!;
    // 段は境界より1つ多く、末尾に「データなし」が付く。
    expect(legend).toHaveLength(painted.display.boundaries.length + 2);
    expect(legend.at(-1)?.key).toBe(LEGEND_NO_DATA_KEY);
  });
});
