// @vitest-environment node
/**
 * `features/route/savedConditions.ts`——保存したコースの名前の案・何が保存されるかの説明・一覧への入れ方。同じ名前で保存すると上書きする。
 *
 * ここで見ないもの:
 * - 説明を保存の前と一覧の行のどこに出すか → `SavedConditionsPanel/SavedConditionsPanel.test.tsx`
 */
import { describe, expect, it } from "vitest";

import { translate } from "@/i18n/config";

import { describeCourse, suggestedConditionName, withSavedCondition, type SavedCondition } from "./savedConditions";

const POINT = { latitude: 35.1, longitude: 139.1 };

const ENTRY: SavedCondition = {
  name: "朝の荒川",
  loop: false,
  distanceTargeted: false,
  distance: "30",
  maxRoutes: "3",
  origin: POINT,
  waypoints: [POINT],
  destination: POINT,
};

// 名前と説明が分ける形: 周回か（周回の間に覚えている目的地は出さない）・距離の目標の有無・経由地の有無。
const SHAPES = {
  loop: { loop: true, distanceTargeted: true, waypoints: [], destination: POINT },
  loopVia: { loop: true, distanceTargeted: true, waypoints: [POINT], destination: null },
  destinationOnly: { loop: false, distanceTargeted: false, waypoints: [], destination: POINT },
} satisfies Record<string, Partial<SavedCondition>>;

const LOOP = translate("route.shape.loop");
const DESTINATION = translate("route.shape.destination");
const KM30 = translate("route.savedConditions.distance", { distance: "30" });
const VIA1 = translate("route.savedConditions.waypoints", { count: "1" });
const MAX3 = translate("route.savedConditions.maxRoutes", { count: "3" });
const SEP = translate("common.listSeparator");

describe("suggestedConditionName", () => {
  it.each([
    ["戻る周回は距離（覚えている目的地は出さない）", SHAPES.loop, `${LOOP} ${KM30}`],
    ["経由地は地点の数", SHAPES.loopVia, `${LOOP} ${KM30} ${VIA1}`],
    ["目的地だけ", SHAPES.destinationOnly, DESTINATION],
  ])("%s", (_, conditions, expected) => {
    expect(suggestedConditionName({ ...ENTRY, ...conditions })).toBe(expected);
  });
});

describe("describeCourse", () => {
  it.each([
    ["戻る周回は距離と候補数", SHAPES.loop, [`${LOOP} ${KM30}`, MAX3].join(SEP)],
    ["経由地は地点の数", SHAPES.loopVia, [`${LOOP} ${KM30}`, VIA1, MAX3].join(SEP)],
    ["目的地だけ", SHAPES.destinationOnly, [DESTINATION, MAX3].join(SEP)],
  ])("%s", (_, conditions, expected) => {
    expect(describeCourse({ ...ENTRY, ...conditions })).toBe(expected);
  });
});

describe("withSavedCondition", () => {
  it("新しい名前は先頭に足し、同じ名前は上書きして先頭へ移す", () => {
    const a = { ...ENTRY, name: "A" };
    const b = { ...ENTRY, name: "B" };
    const newerA = { ...a, distance: "50" };

    expect(withSavedCondition([a], b)).toEqual([b, a]);
    expect(withSavedCondition([b, a], newerA)).toEqual([newerA, b]);
  });
});
