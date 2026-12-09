/**
 * `components/ui/GuideText/GuideText.tsx`——説明・案内の文を、段落と箇条書きに分け、言葉のまとまりの間で折り返せる形で描く。
 *
 * 見るもの: 改行は段落に、続く「・」の行は1つの箇条書きになること。
 * 文の字を変えずに、言葉のまとまりの間にだけ折り返せる印を置くこと（どこで分けるかは BudouX が決めるので見ない）。
 */
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { GuideText } from "./GuideText";

describe("GuideText", () => {
  it("文の字は変えず、言葉のまとまりの間にだけ折り返せる印を置く", () => {
    const text = "雨の降っている所と、この先の雨雲を、時刻を動かして見られます。";
    render(
      <p data-testid="guide">
        <GuideText text={text} />
      </p>,
    );

    const guide = screen.getByTestId("guide");
    expect(guide).toHaveTextContent(text);
    expect(guide.querySelectorAll("wbr").length).toBeGreaterThan(0);
  });

  it("改行で段落を分け、続く「・」の行を1つの箇条書きにまとめる", () => {
    render(
      <p data-testid="guide">
        <GuideText text={"頭の文です。\n・1つ目\n・「ルート生成」で作る\n間の文です。\n・2つ目の箇条書き"} />
      </p>,
    );

    const lists = screen.getAllByRole("list");
    expect(
      lists.map((list) =>
        within(list)
          .getAllByRole("listitem")
          .map((item) => item.textContent),
      ),
    ).toEqual([["・1つ目", "・「ルート生成」で作る"], ["・2つ目の箇条書き"]]);
    expect(screen.getByText("頭の文です。")).not.toBe(screen.getByText("間の文です。"));
    expect(screen.getByTestId("guide")).toHaveTextContent(
      "頭の文です。・1つ目・「ルート生成」で作る間の文です。・2つ目の箇条書き",
    );
  });
});
