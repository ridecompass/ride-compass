// @vitest-environment node
/**
 * `features/route/RouteProfile/distanceTicks.ts: distanceTicks`——道のりのグラフの距離の目盛りの札を、段の幅と字の大きさで
 * 重ならないように置くこと。札が重なると「20」と右端の「22.9km」が「2022.9km」と読める。
 *
 * 重なりは、札の字を字の大きさの0.6倍の幅（数字を等幅で出す字体の数字の幅）で並べた箱どうしで見る。
 */
import { describe, expect, it } from "vitest";

import { distanceTicks } from "./distanceTicks";

/** スマホ（390px）の板の中の目盛りの段の幅と、PC の走行中の地図の下の段の幅。 */
const PHONE_PX = 352;
const WIDE_PX = 1000;
const CAPTION_PX = 12;
const BODY_PX = 14;

type Box = { left: number; right: number };

/** 札の箱（左端・刻み・右端の順）。 */
function labelBoxes(startKm: number, endKm: number, widthPx: number, fontPx: number): Box[] {
  const axis = distanceTicks({ startKm, endKm }, widthPx, fontPx);
  const width = (text: string) => text.length * fontPx * 0.6;
  return [
    { left: 0, right: width(axis.start) },
    ...axis.ticks.map(({ label, ratio }) => ({
      left: ratio * widthPx - width(label) / 2,
      right: ratio * widthPx + width(label) / 2,
    })),
    { left: widthPx - width(axis.end), right: widthPx },
  ];
}

describe("distanceTicks", () => {
  it("22.9kmのルートをスマホの幅で並べると、右端の全長の札に重なる「20」を出さない", () => {
    const axis = distanceTicks({ startKm: 0, endKm: 22.9 }, PHONE_PX, CAPTION_PX);
    expect(axis).toEqual({
      start: "0",
      ticks: [5, 10, 15].map((km) => expect.objectContaining({ km, label: String(km) })),
      end: "22.9km",
    });
  });

  it.each([
    { startKm: 0, endKm: 22.9, widthPx: PHONE_PX, fontPx: CAPTION_PX },
    { startKm: 0, endKm: 50, widthPx: PHONE_PX, fontPx: CAPTION_PX },
    { startKm: 0, endKm: 50, widthPx: PHONE_PX, fontPx: BODY_PX },
    { startKm: 0, endKm: 9.8, widthPx: PHONE_PX, fontPx: CAPTION_PX },
    { startKm: 0, endKm: 148.6, widthPx: PHONE_PX, fontPx: CAPTION_PX },
    { startKm: 0, endKm: 22.9, widthPx: WIDE_PX, fontPx: BODY_PX },
    { startKm: 0, endKm: 50, widthPx: WIDE_PX, fontPx: BODY_PX },
    { startKm: 20.4, endKm: 30.4, widthPx: PHONE_PX, fontPx: CAPTION_PX },
    { startKm: 47.7, endKm: 49.9, widthPx: PHONE_PX, fontPx: CAPTION_PX },
  ])(
    "$startKm〜$endKm km を幅 $widthPx px・字 $fontPx px で並べると、刻みの札があり、どの札も隣と重ならない",
    ({ startKm, endKm, widthPx, fontPx }) => {
      const boxes = labelBoxes(startKm, endKm, widthPx, fontPx);
      expect(boxes.length).toBeGreaterThan(2);
      for (let index = 1; index < boxes.length; index += 1)
        expect(boxes[index].left).toBeGreaterThan(boxes[index - 1].right);
    },
  );

  it("広げた範囲では、左端に範囲の始まりの距離を出し、刻みは範囲の中にだけ置く", () => {
    const axis = distanceTicks({ startKm: 20.4, endKm: 30.4 }, PHONE_PX, CAPTION_PX);
    expect(axis.start).toBe("20.4");
    expect(axis.end).toBe("30.4km");
    expect(axis.ticks.every(({ km }) => km > 20.4 && km < 30.4)).toBe(true);
  });

  it("段の幅が分からない間は、刻みを出さない", () => {
    expect(distanceTicks({ startKm: 0, endKm: 50 }, 0, CAPTION_PX).ticks).toEqual([]);
  });
});
