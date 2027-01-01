// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { PlanePoint } from "@/lib/localPlane";

import { HEAD_LENGTH, MAX_ZOOM, ROUTE_STROKE, turnArrowLayout, VIEW } from "./turnArrowLayout";
import type { TurnShape } from "./turnShape";

// 曲がる所の絵の配置。絵（SVG）へ写す所は、走行モードの画面を撮って確かめる。

/** 交差点へ下から30m上って入り、`after`へ抜ける形（平面のm、`y`は上が正）。 */
function shapeOf(after: PlanePoint[], otherRoadsDeg: number[] = []): TurnShape {
  return {
    before: [
      { x: 0, y: -30 },
      { x: 0, y: 0 },
    ],
    after: [{ x: 0, y: 0 }, ...after],
    otherRoadsDeg,
    upDeg: 0,
  };
}

const TURNS = {
  左折: shapeOf([{ x: -30, y: 0 }]),
  右折: shapeOf([{ x: 30, y: 0 }]),
  Uターン: shapeOf([{ x: 0, y: -30 }]),
  斜めの左折: shapeOf([{ x: -21, y: 21 }]),
};

function expectInsideFrame(layout: ReturnType<typeof turnArrowLayout>) {
  const r = ROUTE_STROKE / 2;
  for (const { x, y } of layout.line) {
    expect(x - r).toBeGreaterThanOrEqual(0);
    expect(x + r).toBeLessThanOrEqual(VIEW);
    expect(y - r).toBeGreaterThanOrEqual(0);
    expect(y + r).toBeLessThanOrEqual(VIEW);
  }
  for (const { x, y } of layout.head) {
    expect(x).toBeGreaterThanOrEqual(0);
    expect(x).toBeLessThanOrEqual(VIEW);
    expect(y).toBeGreaterThanOrEqual(0);
    expect(y).toBeLessThanOrEqual(VIEW);
  }
}

describe("turnArrowLayout", () => {
  it.each(Object.entries(TURNS))("%s: ルートの線（太さを含む）と矢じりが枠の内に収まる", (_, shape) => {
    expectInsideFrame(turnArrowLayout(shape));
  });

  it.each(["左折", "右折", "Uターン"] as const)("%s: 交差点を真ん中に置く縮尺より大きく描く", (name) => {
    // 交差点を真ん中に置くと、曲がらない側の半分が空くので、そこを使って大きくする。
    expect(turnArrowLayout(TURNS[name]).zoom).toBeGreaterThan(1.3);
  });

  it("手前・先が短い曲がる所も、拡大は上限で止める", () => {
    const short: TurnShape = {
      before: [
        { x: 0, y: -2 },
        { x: 0, y: 0 },
      ],
      after: [
        { x: 0, y: 0 },
        { x: -2, y: 0 },
      ],
      otherRoadsDeg: [],
      upDeg: 0,
    };
    expect(turnArrowLayout(short).zoom).toBeCloseTo(MAX_ZOOM);
  });

  it("ほかの道は、交差点から枠の縁まで描く", () => {
    // 左折では、交差点が右上へ寄り、右と上の道は短い切れ端になる。
    const layout = turnArrowLayout(shapeOf([{ x: -30, y: 0 }], [0, 90, 225]));
    expect(layout.otherRoads).toHaveLength(3);
    for (const [start, end] of layout.otherRoads) {
      expect(start).toEqual(layout.crossing);
      const onEdge = [end.x, end.y].some((v) => Math.abs(v) < 1e-6 || Math.abs(v - VIEW) < 1e-6);
      expect(onEdge).toBe(true);
    }
    const [up, right] = layout.otherRoads;
    expect(up[1].x).toBeCloseTo(layout.crossing.x);
    expect(up[1].y).toBeCloseTo(0);
    expect(right[1].x).toBeCloseTo(VIEW);
    expect(right[1].y).toBeCloseTo(layout.crossing.y);
  });

  it.each([
    [
      "最後の一片が短い左折",
      [
        { x: -29.9, y: 0 },
        { x: -30, y: 0.05 },
      ],
      -1,
    ],
    ["先の道が矢じりより短い右折", [{ x: 2, y: 0 }], 1],
  ] as const)("%s: 矢じりは角をまたがず、先の道の進む向きを指す", (_, after, sign) => {
    const layout = turnArrowLayout(shapeOf([...after]));
    const [tip, left, right] = layout.head;
    const base = { x: (left.x + right.x) / 2, y: (left.y + right.y) / 2 };
    // 最後の一片の傾きに引かれない。
    expect(Math.abs(tip.y - base.y)).toBeLessThan(1);
    expect(Math.sign(tip.x - base.x)).toBe(sign);
    expect(layout.line.at(-1)!.x).toBeCloseTo(base.x);
    expect(layout.line.at(-1)!.y).toBeCloseTo(base.y);
  });

  it("先の道の最後の一片が短くても、矢じりは決まった長さ", () => {
    const [tip, left, right] = turnArrowLayout(
      shapeOf([
        { x: -29.9, y: 0 },
        { x: -30, y: 0.05 },
      ]),
    ).head;
    expect(Math.hypot(tip.x - (left.x + right.x) / 2, tip.y - (left.y + right.y) / 2)).toBeCloseTo(HEAD_LENGTH, 1);
  });

  it("鋭い左折では、入る線と出る線が交わる所でつながり、交差点より先へ行き過ぎない", () => {
    const layout = turnArrowLayout(shapeOf([{ x: -21, y: -21 }]));
    expect(layout.line).toHaveLength(3);
    expect(Math.min(...layout.line.map(({ y }) => y))).toBeGreaterThan(layout.crossing.y);
  });

  it("先の道が巻いて手前の道と交わる所では、線を切らない", () => {
    const layout = turnArrowLayout(
      shapeOf([
        { x: 10, y: 0 },
        { x: 10, y: -10 },
        { x: -10, y: -10 },
      ]),
    );
    // 右へ出た部分が残る。
    expect(Math.max(...layout.line.map(({ x }) => x))).toBeGreaterThan(layout.crossing.x + 5);
  });
});
