/**
 * 「ルート生成」のボタン。
 *
 * 見ること: 名前が、作っている間は進み方に、条件を変えたあとは変えたことを添えた名前になること（知らせを外したときは添えない）。
 * ここで見ないもの: 進み方の文の組み立て → `features/route/useRouteGeneration.test.ts`。押せない間とつないだ距離 →
 * `app/page.mobile.test.tsx`。
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { translate } from "@/i18n/config";
import { CONDITIONS_DIRTY_TEXT } from "@/features/route/useRouteGeneration";
import { IDLE_GENERATION } from "@/testing/routeForm";
import CreateRouteButton from "./CreateRouteButton";

const PROGRESS = translate("route.generation.running", { seconds: "3" });

describe("生成", () => {
  it.each<[string, { running: boolean; conditionsDirty: boolean; markDirty?: boolean }, string]>([
    ["作っている間は、進み方", { running: true, conditionsDirty: false }, PROGRESS],
    [
      "条件を変えたあとは、変えたことを添えた名前",
      { running: false, conditionsDirty: true },
      translate("route.generate.nameDirty", { dirty: CONDITIONS_DIRTY_TEXT }),
    ],
    [
      "条件を変えても知らせを外せば、ボタンの名前",
      { running: false, conditionsDirty: true, markDirty: false },
      translate("route.generate.name"),
    ],
    ["それ以外は、ボタンの名前", { running: false, conditionsDirty: false }, translate("route.generate.name")],
  ])("名前は、%s", (_, { markDirty, ...state }, name) => {
    render(
      <CreateRouteButton
        generation={{ ...IDLE_GENERATION, ...state, progressLabel: state.running ? PROGRESS : undefined }}
        markDirty={markDirty}
      />,
    );
    expect(screen.getByRole("button", { name })).toBeInTheDocument();
  });
});
