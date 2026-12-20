// @vitest-environment node
/**
 * `features/ride/turnCall.ts`——次に曲がる所までの道のりから読む段を決め、段ごとの言葉を作る。
 *
 * ここで見ないもの: 走行中のページで、音声案内を入れている間に段ごとに1回ずつ読むこと → `app/page.ride.test.tsx`
 */
import { describe, expect, it } from "vitest";

import { TURN_CALL_POINTS_M, turnCallStage, turnCallText } from "./turnCall";

const [FAR_M, NEAR_M, SOON_M] = TURN_CALL_POINTS_M;

describe("turnCallStage", () => {
  it.each([
    { distanceM: FAR_M + 1, expected: 0 },
    { distanceM: FAR_M, expected: 1 },
    { distanceM: NEAR_M + 1, expected: 1 },
    { distanceM: NEAR_M, expected: 2 },
    { distanceM: SOON_M + 1, expected: 2 },
    { distanceM: SOON_M, expected: 3 },
  ])("$distanceM m → $expected", ({ distanceM, expected }) => {
    expect(turnCallStage(distanceM)).toBe(expected);
  });
});

describe("turnCallText", () => {
  it.each([
    // 次の曲がる所として知らせる段は、1km からキロで小数1桁まで読み、端の0は読まない。
    { stage: 0, distanceM: 1234, read: "1.2", notRead: ["1234", "1200"] },
    { stage: 0, distanceM: 2010, read: "2", notRead: ["2010", "2000", "2.0"] },
    // 丸めて1kmになる道のりもキロで読む。
    { stage: 0, distanceM: 980, read: "1", notRead: ["980", "1000", "1.0"] },
    { stage: 0, distanceM: 640, read: "650", notRead: ["640", "0.6"] },
    // 手前の所をまたいだ直後の道のりは、その所の数で読む。
    { stage: 1, distanceM: 494, read: "500", notRead: ["494", "0.5"] },
  ])("段 $stage の $distanceM m は、道のりを $read と読む", ({ stage, distanceM, read, notRead }) => {
    const text = turnCallText(stage, "right", distanceM, false);
    expect(text).toContain(read);
    for (const other of notRead) expect(text).not.toContain(other);
  });

  it("次の曲がる所として知らせる段と手前の段とで言い方を分け、どちらも曲がる向きを入れる", () => {
    expect(turnCallText(0, "right", 500, false)).not.toBe(turnCallText(1, "right", 500, false));
    expect(turnCallText(1, "left", 500, false)).not.toBe(turnCallText(1, "right", 500, false));
  });

  it("最後の所を過ぎた段は、道のりを読まずに「まもなく」と読む", () => {
    const text = turnCallText(3, "uturn", 42, false);
    for (const distance of ["42", "40", "50"]) expect(text).not.toContain(distance);
    expect(text).not.toBe(turnCallText(3, "left", 42, false));
  });

  it("曲がった先が押して歩く道なら、向きの言葉に続けてそのことを読む", () => {
    const call = turnCallText(1, "right", 500, false);
    const text = turnCallText(1, "right", 500, true);
    expect(text).toContain(call);
    expect(text).not.toBe(call);
  });
});
