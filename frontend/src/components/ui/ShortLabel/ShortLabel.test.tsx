/**
 * `components/ui/ShortLabel/ShortLabel.tsx`——狭い所に短い名前を見せ、読み上げは元の名前にする部品。
 *
 * 見るもの: 短い名前があれば、それを読み上げから外して出し、読み上げは元の名前のままにすること。無ければ元の名前を出すこと。
 *
 * ここで見ないもの: 元の名前を画面から隠すこと——`sr-only`の見た目はTailwindの規則で、テスト環境はその規則を作らない。
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ShortLabel } from "./ShortLabel";

describe("ShortLabel", () => {
  it.each([
    { short: "自転車道", hidden: ["自転車道"] },
    { short: null, hidden: [] },
    // 名前と同じ略名は、同じ語を二重に置かない。
    { short: "自転車専用道・自転車指定の道", hidden: [] },
  ])("短い名前$shortを出しても、読み上げは元の名前のまま", ({ short, hidden }) => {
    render(
      <button type="button">
        <ShortLabel label="自転車専用道・自転車指定の道" short={short} />
      </button>,
    );
    expect(screen.getByRole("button", { name: "自転車専用道・自転車指定の道" })).toBeInTheDocument();
    const unread = [...document.querySelectorAll('[aria-hidden="true"]')].map((element) => element.textContent);
    expect(unread).toEqual(hidden);
  });
});
