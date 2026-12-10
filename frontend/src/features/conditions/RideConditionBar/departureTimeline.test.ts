// @vitest-environment node
// 時刻はどれも時点（オフセット付き）で与え、期待値はテストを動かす環境の時刻帯によらない。
import { describe, expect, it } from "vitest";

import { jst } from "@/testing/jst";
import { mapDisplay } from "@/types/generated/mapDisplay";

import { buildDepartureFrames, buildDepartureTimeline } from "./departureTimeline";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe("buildDepartureTimeline（出発時刻を選ぶ目盛り）", () => {
  it("5分刻みは、開いた時刻を5分刻みへ切り下げた「今」から60分先までを5分ずつ並べ、その先はつながない", () => {
    const times = buildDepartureTimeline(jst("2026-09-24T09:07"), "5min");
    expect(times[0]).toEqual(jst("2026-09-24T09:05"));
    expect(times.every((t, i) => i === 0 || t.getTime() - times[i - 1].getTime() === 5 * MINUTE)).toBe(true);
    expect(times.at(-1)).toEqual(jst("2026-09-24T10:05"));
  });

  it.each([
    ["正時でない時刻に開くと、「今」の次は次の正時", "2026-09-24T09:07", "2026-09-24T09:05", "2026-09-24T10:00"],
    ["正時ちょうどに開くと、「今」の次は1時間後の正時", "2026-09-24T09:00", "2026-09-24T09:00", "2026-09-24T10:00"],
  ])("1時間刻みは、先頭を「今」にし、その先は正時だけを並べる（%s）", (_case, anchor, now, next) => {
    const times = buildDepartureTimeline(jst(anchor), "hour");
    expect(times.slice(0, 2)).toEqual([jst(now), jst(next)]);
    const hourly = times.slice(1);
    expect(hourly.every((t, i) => i === 0 || t.getTime() - hourly[i - 1].getTime() === HOUR)).toBe(true);
  });

  it("1時間刻みは、開いた時刻からMSMの予報を読む先までのうち最後の正時で終わる", () => {
    const times = buildDepartureTimeline(jst("2026-09-24T09:07"), "hour");
    expect(times.at(-1)).toEqual(
      new Date(jst("2026-09-24T09:00").getTime() + mapDisplay.weather.msmForecastHours * HOUR),
    );
  });
});

describe("buildDepartureFrames（目盛りの表記）", () => {
  it("5分刻みは、毎時0分と30分を長い線にして時刻を書き、15分と45分を中の線にする", () => {
    const times = ["09:55", "10:00", "10:15", "10:30"].map((hm) => jst(`2026-09-24T${hm}`));
    const frames = buildDepartureFrames(times, "5min");
    expect(frames.map((f) => f.tick)).toEqual([undefined, "major", "mid", "major"]);
    expect(frames.map((f) => f.tickLabel)).toEqual([undefined, "10:00", undefined, "10:30"]);
  });

  it("1時間刻みは、日本時間の6時間ごとを長い線にして時刻を書き、その間の3時間目を中の線にし、正時でない先頭の「今」は短い線にする", () => {
    const times = ["05:55", "06:00", "07:00", "09:00"].map((hm) => jst(`2026-09-24T${hm}`));
    const frames = buildDepartureFrames(times, "hour");
    expect(frames.map((f) => f.tick)).toEqual([undefined, "major", undefined, "mid"]);
    expect(frames.map((f) => f.tickLabel)).toEqual([undefined, "06:00", undefined, undefined]);
  });
});
