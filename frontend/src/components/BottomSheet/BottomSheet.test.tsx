/**
 * `components/BottomSheet/BottomSheet.tsx`——地図の下の板。
 *
 * 見るもの: つまみを押すと 閉じる→小→中→小 と送ること、引くと引いた向きへ1段動き、引いたあとに届く押す出来事では変わらないこと、
 * 見出しの行の縦の払いで向きへ1段動き、横の動きの大きい払いでは変わらないこと。
 *
 * ここで見ないもの: 引いている間の高さと、板が覆う高さを地図の隅へ渡すこと（実寸が要る。`e2e/mobile-route-result.spec.ts`）。
 * 段ごとに何を出すか（中身が決める）→ `app/page.mobile.test.tsx`。
 */
import { translate } from "@/i18n/config";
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

const grip = () => screen.getByRole("button", { name: translate("common.bottomSheet.handle") });
const level = () => screen.getByRole("region", { name: "板" }).getAttribute("data-level");

describe("BottomSheet", () => {
  it("つまみを押すと、閉じる→小→中→小 と送る", async () => {
    render(<Harness initial="closed" />);

    await userEvent.click(grip());
    expect(level()).toBe("small");
    await userEvent.click(grip());
    expect(level()).toBe("medium");
    await userEvent.click(grip());
    expect(level()).toBe("small");
  });

  it.each([
    ["small", 300, "medium"],
    ["medium", 700, "small"],
    ["small", 700, "closed"],
    ["closed", 300, "small"],
  ] as const)(
    "%sの段からつまみを y=%d まで引くと引いた向きへ1段動いて%sになり、続けて届く押す出来事では変わらない",
    (initial, toY, after) => {
      render(<Harness initial={initial} />);

      fireEvent.pointerDown(grip(), { pointerId: 1, clientY: 500 });
      fireEvent.pointerMove(grip(), { pointerId: 1, clientY: toY });
      fireEvent.pointerUp(grip(), { pointerId: 1, clientY: toY });
      fireEvent.click(grip());

      expect(level()).toBe(after);
    },
  );

  it.each([
    ["下へ払う", "medium", { x: 100, y: 200 }, "small"],
    ["下へ払う", "small", { x: 100, y: 200 }, "closed"],
    ["上へ払う", "small", { x: 100, y: 0 }, "medium"],
    ["横の動きの方が大きい", "small", { x: 300, y: 20 }, "small"],
  ] as const)("見出しの行を%sと（%sの段から）、%sになる", (_, initial, end, after) => {
    render(<Harness initial={initial} />);
    const header = screen.getByText("見出し").parentElement!;

    fireEvent.touchStart(header, { touches: [{ clientX: 100, clientY: 100 }] });
    fireEvent.touchEnd(header, { changedTouches: [{ clientX: end.x, clientY: end.y }] });

    expect(level()).toBe(after);
  });
});
