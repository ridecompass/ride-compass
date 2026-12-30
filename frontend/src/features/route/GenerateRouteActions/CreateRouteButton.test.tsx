/**
 * 「ルート生成」のボタンと、作っている間の「結果を表示」。
 *
 * 見ること: 作っている間は「結果を表示」に替わり、見せられるルートがそろうまで押せず、そろえば押すと切り上げること。
 * ここで見ないもの: 進み方の文の組み立て → `features/route/useRouteGeneration.test.ts`。条件を変えたあとの印と名前・押せない間と
 * つないだ距離 → `app/page.test.tsx`・`app/page.mobile.test.tsx`。
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { translate } from "@/i18n/config";
import { IDLE_GENERATION } from "@/testing/routeForm";
import CreateRouteButton from "./CreateRouteButton";

const RUNNING = { ...IDLE_GENERATION, running: true };
const showResultButton = () => screen.getByRole("button", { name: translate("route.generation.showResult") });

it("作っている間の「結果を表示」は、見せられるルートがそろってから押せ、押すと検索を切り上げる", async () => {
  const showResult = vi.fn();
  const { rerender } = render(<CreateRouteButton shape={() => null} generation={RUNNING} />);
  expect(showResultButton()).toBeDisabled();

  rerender(<CreateRouteButton shape={() => null} generation={{ ...RUNNING, showResult }} />);
  await userEvent.click(showResultButton());

  expect(showResult).toHaveBeenCalledOnce();
});
