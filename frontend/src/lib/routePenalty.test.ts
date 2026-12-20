/**
 * `lib/routePenalty.ts`——内訳の行と負荷の書き方。
 *
 * 見るもの: 一覧が届くまで・取れない間の行の名前と軸の色。好む道で下げた分が上回った負荷を「−」で書くこと。おすすめの理由の項
 * （分へ丸めて0の補正を落とすこと・周回だけ1kmあたりを添えること・理由を出さない候補）。
 *
 * ここで見ないもの: 軸の行の並びと事実 → `features/route/RouteProfile/RouteProfile.test.tsx`。
 */
import { describe, expect, it } from "vitest";

import { makeRouteCandidate } from "@/testing/routeFixtures";
import palette from "@/types/generated/palette.json";

import { costAxisColor, formatPenalty, penaltyRows, recommendationReason, type PenaltyCatalog } from "./routePenalty";

const AXIS_SECONDS = { stopping: 30 };
const NOT_LOADED: Omit<PenaltyCatalog, "failed"> = {
  axes: [],
  axisColors: {},
  loaded: false,
};

describe("penaltyRows", () => {
  it.each([
    [false, "読み込み中"],
    [true, "取得できません"],
  ])("一覧が届いていない間（失敗 %s）は、どの行の名前も「%s」", (failed, label) => {
    expect(penaltyRows(AXIS_SECONDS, { ...NOT_LOADED, failed }).map((row) => row.label)).toEqual([label]);
  });

  it("好む道で下げた分が上乗せを上回った負荷は「−」で書く", () => {
    expect([formatPenalty(-180), formatPenalty(660), formatPenalty(0)]).toEqual(["−3分", "+11分", "+0分"]);
  });
});

describe("costAxisColor", () => {
  it("一覧が届くまでは中立の色、届いたら一覧が配るその軸の色で、届いた一覧に無い軸は既定の色で塗らずに投げる", () => {
    expect(costAxisColor(NOT_LOADED, "stopping")).toBe(palette.semantic.neutral);
    expect(costAxisColor({ axisColors: { stopping: "#000007" }, loaded: true }, "stopping")).toBe("#000007");
    expect(() => costAxisColor({ axisColors: { other: "red" }, loaded: true }, "stopping")).toThrow();
  });
});

describe("recommendationReason", () => {
  // 費用は所要時間と内訳の和（backend の`cost_seconds`）。
  const candidate = (
    kind: "loop" | "destination" | "spliced",
    duration: number | null,
    adjust: { preferred?: number; avoided?: number; rideBand?: number; turn?: number } = {},
  ) => {
    const { preferred = 0, avoided = 0, rideBand = 0, turn = 0 } = adjust;
    const burden = 480;
    return makeRouteCandidate({
      kind,
      distance_km: 20,
      estimated_duration_seconds: duration,
      cost_seconds: (duration ?? 0) + burden + preferred + avoided + rideBand + turn,
      penalty: {
        axis_seconds: { stopping: burden },
        preferred_seconds: preferred,
        avoided_seconds: avoided,
        ride_band_seconds: rideBand,
        turn_penalty_seconds: turn,
        total_seconds: burden + preferred + avoided + rideBand + turn,
        burden_seconds: burden,
      },
    });
  };

  it("所要時間と負荷に、分へ丸めて0でない補正だけを足し、周回にだけ1kmあたりの費用を添える", () => {
    expect(recommendationReason(candidate("loop", 3960, { preferred: -100, avoided: 20, rideBand: -29 }))).toEqual({
      terms: [
        { term: "duration", seconds: 3960 },
        { term: "burden", seconds: 480 },
        { term: "avoidance", seconds: -80 },
      ],
      totalSeconds: 4331,
      perKmSeconds: 4331 / 20,
    });
    expect(recommendationReason(candidate("destination", 3960, { rideBand: -180, turn: 60 }))).toEqual({
      terms: [
        { term: "duration", seconds: 3960 },
        { term: "burden", seconds: 480 },
        { term: "rideBand", seconds: -180 },
        { term: "uturn", seconds: 60 },
      ],
      totalSeconds: 4320,
      perKmSeconds: null,
    });
  });

  it("組み合わせたルートと所要時間の無い候補には理由を出さない", () => {
    expect(recommendationReason(candidate("spliced", 3960))).toBeNull();
    expect(recommendationReason(candidate("loop", null))).toBeNull();
  });
});
