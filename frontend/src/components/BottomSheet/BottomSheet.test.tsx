/**
 * `components/BottomSheet/BottomSheet.tsx`——地図の下の板。
 *
 * 見るもの: つまみを押すと小と中が入れ替わること、引くと引いた向きの段へ決まり、引いたあとに届く押す出来事では変わらないこと、
 * 見出しの行の縦の払いで向きの段へ移り、横の動きの大きい払いでは変わらないこと。
 *
 * ここで見ないもの: 引いている間の高さと、板が覆う高さを地図の隅へ渡すこと（実寸が要る。`e2e/mobile-route-result.spec.ts`）。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import BottomSheet, { type SheetLevel } from "./BottomSheet";

function Harness({ initial }: { initial: SheetLevel }) {
  const [level, setLevel] = useState(initial);
  return (
    <BottomSheet title="板" level={level} onLevelChange={setLevel} header={<p>見出し</p>}>
      中身
    </BottomSheet>
  );
}

const grip = () => screen.getByRole("button", { name: "パネルを広げる" });
const expanded = () => grip().getAttribute("aria-expanded") === "true";

describe("BottomSheet", () => {
  it("つまみを押すと、小と中が入れ替わる", async () => {
    render(<Harness initial="small" />);

    await userEvent.click(grip());
    expect(expanded()).toBe(true);
    await userEvent.click(grip());
    expect(expanded()).toBe(false);
  });

  it.each([
    ["small", 300, true],
    ["medium", 700, false],
  ] as const)(
    "%sの段からつまみを y=%d まで引くと引いた向きの段へ決まり、続けて届く押す出来事では変わらない",
    (initial, toY, toMedium) => {
      render(<Harness initial={initial} />);

      fireEvent.pointerDown(grip(), { pointerId: 1, clientY: 500 });
      fireEvent.pointerMove(grip(), { pointerId: 1, clientY: toY });
      fireEvent.pointerUp(grip(), { pointerId: 1, clientY: toY });
      fireEvent.click(grip());

      expect(expanded()).toBe(toMedium);
    },
  );

  it.each([
    ["下へ払う", "medium", { x: 100, y: 200 }, false],
    ["上へ払う", "small", { x: 100, y: 0 }, true],
    ["横の動きの方が大きい", "small", { x: 300, y: 20 }, false],
  ] as const)("見出しの行を%sと（%sの段から）、中へ広げるかが決まる", (_, initial, end, toMedium) => {
    render(<Harness initial={initial} />);
    const header = screen.getByText("見出し").parentElement!;

    fireEvent.touchStart(header, { touches: [{ clientX: 100, clientY: 100 }] });
    fireEvent.touchEnd(header, { changedTouches: [{ clientX: end.x, clientY: end.y }] });

    expect(expanded()).toBe(toMedium);
  });
});
