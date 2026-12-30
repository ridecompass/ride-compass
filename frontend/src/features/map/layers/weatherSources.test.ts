// @vitest-environment node
import { describe, expect, it } from "vitest";

import { jmaDeliveryOf } from "@/testing/jmaDeliveries";
import jmaExpectations from "@/types/generated/jma-expectations.json";

import {
  jmaStageFrames,
  selectFrame,
  sourceTimeline,
  type FrameRule,
  type StageFrameRef,
  type JmaStage,
} from "./weatherSources";

/** 配信元の段。配信要素のidだけで見分ける（idは架空）。 */
const jmaStage = (id: string): JmaStage => ({
  origin: "jma",
  kind: "rasterTile",
  delivery: { ...jmaDeliveryOf("hrpns"), id } as JmaStage["delivery"],
});
/** 配信元の段のコマ（このファイルは配信元の段だけをつなぐ）。 */
const jmaRef = (ref: StageFrameRef) => {
  if (ref.origin !== "jma") throw new Error("配信元の段のコマではない");
  return ref;
};
/** コマがどの段のものか。 */
const stageOf = (ref: StageFrameRef) => jmaRef(ref).delivery.id;

describe("sourceTimeline（段を1本の時系列へつなぐ）", () => {
  it("各段が最初に描くコマはbackendの表（段が重なる・途中の段が空・全段が空等）と同じ", () => {
    const rows = jmaExpectations.stage_first_frames;
    expect(rows.length).toBeGreaterThan(0);
    for (const { scene, stages, first_frames } of rows) {
      const timeline = sourceTimeline(stages.map((frames, stage) => jmaStageFrames(jmaStage(`${stage}`), frames)));
      const firsts = stages.map((_, stage) => {
        const first = timeline.find((each) => stageOf(each.ref) === `${stage}`);
        return first === undefined ? null : jmaRef(first.ref).frame;
      });
      expect(firsts, scene).toEqual(first_frames);
    }
  });
});

describe("selectFrame（選んだ時刻に描くコマ）", () => {
  const now = new Date("2026-09-24T00:00:00Z");
  const seconds = (value: number) => new Date(now.getTime() + value * 1000);
  const minutes = (value: number) => seconds(value * 60);
  // 0分・10分・20分の3コマ。
  const frames = [0, 10, 20].map((value) => ({ time: minutes(value), ref: value }));
  const nearest: FrameRule = { kind: "nearest", windowMinutes: null };
  const latestObservation: FrameRule = { kind: "latestObservation", windowMinutes: 20 };
  const windowed: FrameRule = { kind: "current", windowMinutes: 180 };

  // コマの端と窓の今の側は、1秒の揺れまで範囲内。
  it.each([
    ["一番近いコマ: 範囲内なら最も近いコマ", nearest, frames, minutes(6), 10],
    ["一番近いコマ: 最初のコマの前は1秒の揺れまで", nearest, frames, seconds(-1), 0],
    [
      "一番近いコマ: 最初のコマより前は描かない（過ぎた時刻に最初のコマを出し続けない）",
      nearest,
      frames,
      minutes(-1),
      undefined,
    ],
    ["一番近いコマ: 最後のコマの後は1秒の揺れまで", nearest, frames, seconds(20 * 60 + 1), 20],
    ["一番近いコマ: 最後のコマより後は描かない", nearest, frames, seconds(20 * 60 + 1.001), undefined],
    ["一番近いコマ: コマが無ければ描かない", nearest, [], now, undefined],
    ["最新の観測: 観測の範囲内は最も近いコマ", latestObservation, frames, minutes(12), 10],
    ["最新の観測: 最新の観測から窓の幅までは最新の観測", latestObservation, frames, minutes(40), 20],
    ["最新の観測: 窓の幅より先では描かない", latestObservation, frames, seconds(40 * 60 + 1), undefined],
    ["最新の観測: 観測が無ければ描かない", latestObservation, [], now, undefined],
    [
      "現在: 窓が無ければ選んだ時刻によらず現在のコマ",
      { kind: "current", windowMinutes: null },
      frames,
      minutes(24 * 60),
      0,
    ],
    ["現在: 窓の今の側は1秒の揺れまで", windowed, frames, seconds(-1), 0],
    ["現在: 今より前は描かない", windowed, frames, seconds(-1.001), undefined],
    ["現在: 窓の幅ちょうどまで", windowed, frames, minutes(180), 0],
    ["現在: 窓の幅より先では描かない", windowed, frames, seconds(180 * 60 + 1), undefined],
  ] as const)("%s", (_scene, rule, given, at, expected) => {
    expect(selectFrame(rule, given, at, now)?.ref).toBe(expected);
  });
});
