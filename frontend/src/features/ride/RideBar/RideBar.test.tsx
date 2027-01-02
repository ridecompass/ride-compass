/**
 * 走りの帯（`features/ride/RideBar/RideBar.tsx`）——走行モードの間、画面の上の1行にルートの残り・到着予想・今の速さを出す。
 *
 * ここで見ないもの:
 * - 走行モードの間だけ天気の帯の代わりに出ること・ルートを外れている間だけ外れたと出すこと → `app/page.ride.test.tsx`
 * - 残りと到着予想の出し方 → `rideRemaining.test.ts`
 * - 速さの右の風 → `features/conditions/WeatherPanel/WeatherPanel.test.tsx`
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import RideBar from "./RideBar";

const bar = () => screen.getByRole("group");
/** 並んだ値の、目に見える文（読み上げだけの項目の名前を除く）。 */
const shownStats = () =>
  Array.from(bar().children).map((stat) => {
    const copy = stat.cloneNode(true) as HTMLElement;
    for (const hidden of copy.querySelectorAll(".sr-only")) hidden.remove();
    return copy.textContent;
  });

type Props = Parameters<typeof RideBar>[0];

function props(overrides: Partial<Props> = {}): Props {
  return { remaining: null, offRoute: false, speedKmh: null, ...overrides };
}

describe("RideBar", () => {
  it.each([
    { case: "速さがあれば時速の整数で出す", speedKmh: 18.4, text: "18km/h" },
    { case: "速さが無ければ、無いことを出す", speedKmh: null, text: "—km/h" },
  ])("$case", ({ speedKmh, text }) => {
    render(<RideBar {...props({ speedKmh })} />);
    expect(bar()).toHaveTextContent(text);
  });

  it.each([
    {
      case: "現在地をまだルートへ当てていなければ、無いことを出す",
      remaining: { remainingKm: null, arrivalAt: null },
      stats: ["—km", "—", "—km/h"],
    },
    {
      case: "選んだ候補が無ければ、残りも到着予想も出さない",
      remaining: null,
      stats: ["—km/h"],
    },
  ])("$case", ({ remaining, stats }) => {
    render(<RideBar {...props({ remaining })} />);
    expect(shownStats()).toEqual(stats);
  });
});
