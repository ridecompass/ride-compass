/** `lib/mapDisplay/costLensPaint.ts: costLensStrip`——ルートの区間を、道のりの割合の幅で段の色に塗る背景。 */
import { expect, it } from "vitest";

import { makeRouteSegment, penaltyFields } from "@/testing/routeFixtures";
import { costLensColorOf, costLensStrip } from "./costLensPaint";

const TOTAL = { axisId: "total", lens: { thresholds: [40, 80] } };

it("区間を走る順に、長さの割合の幅で、その区間の値の段の色に塗る", () => {
  const easy = makeRouteSegment({ distance_km: 3, ...penaltyFields({ climb: 30 }, 3) });
  const hard = makeRouteSegment({ distance_km: 1, ...penaltyFields({ climb: 100 }, 1) });
  const colorOf = costLensColorOf(TOTAL, "light");
  expect(colorOf(10)).not.toBe(colorOf(100));
  expect(costLensStrip([easy, hard], TOTAL, "light")).toBe(
    `linear-gradient(to right, ${colorOf(10)} 0.00% 75.00%, ${colorOf(100)} 75.00% 100.00%)`,
  );
});
