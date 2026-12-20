// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  popupBesideLine,
  popupInsideVisible,
  popupReveal,
  watchMarks,
  type MarksWatch,
  type ScreenBox,
} from "./popupPlacement";

const VISIBLE: ScreenBox = { left: 0, top: 50, right: 400, bottom: 600 };
/** 地図の枠の内側。見えている所と同じ幅（重ねた部品が横に無い地図）。 */
const FRAME = { left: 0, right: 400 };

/** 左上と大きさから、小窓の矩形を作る。 */
const popupAt = (left: number, top: number, width = 200, height = 150): ScreenBox => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
});

describe("popupInsideVisible", () => {
  it("見えている所に収まっている小窓は動かさない", () => {
    expect(popupInsideVisible(popupAt(100, 200), VISIBLE, FRAME)).toEqual({ left: 100, top: 200 });
  });

  it("はみ出した小窓は、はみ出した辺を見えている所の辺に合わせる", () => {
    expect(popupInsideVisible(popupAt(-30, 20), VISIBLE, FRAME)).toEqual({ left: 0, top: 50 });
    expect(popupInsideVisible(popupAt(350, 500), VISIBLE, FRAME)).toEqual({ left: 200, top: 450 });
  });

  it("見えている所より大きい小窓は、上を揃え、横は地図の枠の内側へ押し込め、枠より広ければ左を揃える", () => {
    // 左右に重ねた部品のある地図（見えている所は 60〜300、枠の内側は 12〜378）。
    const narrow = { ...VISIBLE, left: 60, right: 300 };
    const frame = { left: 12, right: 378 };
    expect(popupInsideVisible(popupAt(60, 300, 366, 700), narrow, frame)).toEqual({ left: 12, top: 50 });
    expect(popupInsideVisible(popupAt(-30, 300, 500, 100), narrow, frame)).toEqual({ left: 12, top: 300 });
  });

  it("残す分を渡すと、左・右・下へはその幅・高さが見えている所に残るまで出られ、上の辺は見えている所に残す", () => {
    const keep = { width: 96, height: 40 };
    expect(popupInsideVisible(popupAt(-100, 200), VISIBLE, FRAME, keep)).toEqual({ left: -100, top: 200 });
    expect(popupInsideVisible(popupAt(-450, 580, 500), VISIBLE, FRAME, keep)).toEqual({ left: -404, top: 560 });
    expect(popupInsideVisible(popupAt(380, 20), VISIBLE, FRAME, keep)).toEqual({ left: 304, top: 50 });
  });

  it("見えている所が無い（描く前・隠れている地図）なら選ばない", () => {
    expect(popupInsideVisible(popupAt(100, 200), { left: 0, top: 50, right: 0, bottom: 600 }, FRAME)).toBeNull();
  });
});

describe("popupBesideLine", () => {
  /** 縦に走る線（上の端`top`・下の端`bottom`の間の点を、真ん中・下の端・上の端の順に持つ）。 */
  const lineFrom = (top: number, bottom: number) => [
    { x: 200, y: (top + bottom) / 2 },
    { x: 210, y: bottom },
    { x: 190, y: top },
  ];

  // 落ちると、区間の小窓が区間に重なり、押した区間が隠れる。見えている所は y=50〜600、間は8px。
  it.each([
    {
      what: "下に収まれば、一番下の点の下へ出す",
      top: 200,
      bottom: 300,
      height: 292,
      expected: { index: 1, anchor: "top" },
    },
    {
      what: "下に収まらず上に収まれば、一番上の点の上へ出す",
      top: 300,
      bottom: 400,
      height: 242,
      expected: { index: 2, anchor: "bottom" },
    },
    { what: "下にも上にも収まらなければ選ばない", top: 300, bottom: 400, height: 243, expected: null },
  ])("$what", ({ top, bottom, height, expected }) => {
    expect(popupBesideLine(lineFrom(top, bottom), height, VISIBLE, 8)).toEqual(expected);
  });
});

describe("watchMarks", () => {
  // 印は配列の参照で見分ける（タブは区間ごとに新しい配列を渡す）。
  const marksA = [{}];
  const marksB = [{}];
  const watchOf = (seen: readonly unknown[] | null, awaitingOf: string | null = null): MarksWatch<string> => ({
    seen,
    awaitingOf,
  });

  it.each([
    {
      what: "タブを開いて印が出たら、印が出たとする",
      watch: watchOf(null),
      input: { drawn: true, justOpened: false, segment: "A", shown: marksA },
      expected: { watch: watchOf(marksA), awaiting: false, arrived: true },
    },
    {
      what: "タブを開いたまま区間を押した直後は、出ている印が前の区間のものでありうるので待つ",
      watch: watchOf(marksA),
      input: { drawn: true, justOpened: true, segment: "B", shown: marksA },
      expected: { watch: watchOf(marksA, "B"), awaiting: true, arrived: false },
    },
    {
      what: "待っていた区間の印が届いたら、印が出たとする",
      watch: watchOf(marksA, "B"),
      input: { drawn: true, justOpened: false, segment: "B", shown: marksB },
      expected: { watch: watchOf(marksB), awaiting: false, arrived: true },
    },
    {
      what: "タブを開いたままグラフでなぞって印が替わっても、印は出ない",
      watch: watchOf(marksA),
      input: { drawn: true, justOpened: false, segment: "B", shown: marksB },
      expected: { watch: watchOf(marksB), awaiting: false, arrived: false },
    },
  ])("$what", ({ watch, input, expected }) => {
    expect(watchMarks(watch, input)).toEqual(expected);
  });
});

describe("popupReveal", () => {
  const quiet = {
    justOpened: false,
    awaiting: false,
    marksArrived: false,
    markHidden: false,
    fitsLine: true,
    fitsShape: true,
  };

  it.each([
    {
      what: "開いた直後に入らなければ、線と印へ寄せる",
      input: { ...quiet, justOpened: true, fitsLine: false },
      expected: "line",
    },
    {
      what: "押した直後に印を待つ間は、線だけで入るかを決める",
      input: { ...quiet, justOpened: true, awaiting: true, fitsLine: false, fitsShape: false },
      expected: "shape",
    },
    {
      what: "印が出て見えていなければ、線と印へ寄せる",
      input: { ...quiet, marksArrived: true, markHidden: true },
      expected: "line",
    },
    {
      what: "開いた直後でも印が出たのでもなければ、寄せない（利用者が動かした地図を戻さない）",
      input: { ...quiet, fitsLine: false, markHidden: true },
      expected: null,
    },
  ])("$what", ({ input, expected }) => {
    expect(popupReveal(input)).toBe(expected);
  });
});
