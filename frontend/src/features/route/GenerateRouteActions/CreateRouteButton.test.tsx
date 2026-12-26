/**
 * 「ルート生成」のボタン。
 *
 * 見ること: 作っている間は、名前が進み方になること。
 * ここで見ないもの: 進み方の文の組み立て → `features/route/useRouteGeneration.test.ts`。条件を変えたあとの印と名前・押せない間と
 * つないだ距離 → `app/page.test.tsx`・`app/page.mobile.test.tsx`。
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { translate } from "@/i18n/config";
import { IDLE_GENERATION } from "@/testing/routeForm";
import CreateRouteButton from "./CreateRouteButton";

const PROGRESS = translate("route.generation.running", { seconds: "3" });

describe("生成", () => {
  it("作っている間は、名前が進み方になる", () => {
    render(<CreateRouteButton generation={{ ...IDLE_GENERATION, running: true, progressLabel: PROGRESS }} />);
    expect(screen.getByRole("button", { name: PROGRESS })).toBeInTheDocument();
  });
});
