/**
 * 「ルート設定」の見出しの操作（候補数の選び手と「ルート生成」のボタン）。
 *
 * 見ること: 候補数の選び手が今の件数を出し、開くと今の数を選んだ状態にし、選ぶと文字列で上げて閉じること。「生成」のボタンの名前が、
 * 作っている間は進み方に、条件を変えたあとは変えたことを添えた名前になること。
 * ここで見ないもの: 進み方の文の組み立て → `features/route/useRouteGeneration.test.ts`。長押しで名前を出し、離しても
 * 押した扱いにしないことは`components/UsageGuide/UsageTooltip.test.tsx`が見る。選べる数の並び——生成物の下限と上限から作る宣言。
 * 開いたときに選んだ数へ焦点を移すこと——Radix の振る舞い。
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { translate } from "@/i18n/config";
import { CONDITIONS_DIRTY_TEXT } from "@/features/route/useRouteGeneration";
import GenerateRouteActions from "./GenerateRouteActions";

const CHOOSE_COUNT = { name: translate("route.generate.chooseCount") };
const PROGRESS = translate("route.generation.running", { seconds: "3" });
const IDLE = { conditionsDirty: false, running: false, progressLabel: "", submit: () => Promise.resolve() };

describe("候補数", () => {
  it("今の件数を出し、開くと今の数を選んだ状態にし、選ぶと文字列で上げて閉じる", async () => {
    const setMaxRoutesInput = vi.fn();
    render(
      <GenerateRouteActions
        generation={IDLE}
        routeCount={{ maxRoutesInput: "8", setMaxRoutesInput }}
        labeled={false}
      />,
    );

    await userEvent.click(
      screen.getByRole("button", { name: translate("route.generate.countWithValue", { count: "8" }) }),
    );
    const menu = within(screen.getByRole("dialog", CHOOSE_COUNT));
    expect(menu.getByRole("radio", { checked: true })).toHaveAccessibleName(
      translate("route.generate.countValue", { count: "8" }),
    );
    await userEvent.click(menu.getByRole("radio", { name: translate("route.generate.countValue", { count: "12" }) }));

    expect(setMaxRoutesInput).toHaveBeenCalledExactlyOnceWith("12");
    expect(screen.queryByRole("dialog", CHOOSE_COUNT)).not.toBeInTheDocument();
  });
});

describe("生成", () => {
  it.each([
    ["作っている間は、進み方", { running: true, conditionsDirty: true }, PROGRESS],
    [
      "条件を変えたあとは、変えたことを添えた名前",
      { running: false, conditionsDirty: true },
      translate("route.generate.nameDirty", { dirty: CONDITIONS_DIRTY_TEXT }),
    ],
    ["それ以外は、ボタンの名前", { running: false, conditionsDirty: false }, translate("route.generate.name")],
  ])("名前は、%s", (_, state, name) => {
    render(
      <GenerateRouteActions
        generation={{ ...IDLE, ...state, progressLabel: PROGRESS }}
        routeCount={{ maxRoutesInput: "8", setMaxRoutesInput: () => {} }}
        labeled
      />,
    );
    expect(screen.getByRole("button", { name })).toBeInTheDocument();
  });
});
