/**
 * `app/admin/page.tsx` の「プリセット」タブ——届いたひな形を並べ、足す・名前と説明と公開を直す・利用者の画面と同じ「負荷」「道路」の
 * 部品で設定を選ぶ・消すを手元で行い、「DBへ保存」で全体を1回で送ること。断られたら理由を出し、直した全体を残すこと。
 *
 * ここで見ないもの:
 * - 「負荷」「道路」の部品が段をどう描き、選んだ段をどう上げるか → `RouteSettingsPanel.test.tsx`・`HardFilterPanel.test.tsx`
 * - 公開したひな形が利用者の画面に並び、選ぶと入れ替わること → `app/page.test.tsx`
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { translate } from "@/i18n/config";
import { describe, expect, it } from "vitest";

import type { RouteProfile } from "@/features/admin/adminApi";
import { DISABLED_LABEL, STANDARD_COST_PREFERENCE } from "@/lib/costPreference";
import { heldReplies, inTurn, onSameOrigin, serveClientConfig, serveCostAxisCatalog } from "@/testing/backendServer";
import {
  AVOIDANCE_LEVELS,
  avoidanceLevelName,
  avoidanceRow,
  clientConfigResponse,
  roadClassCatalog,
} from "@/testing/clientConfig";

import AdminPage from "./page";

const PATH = "/admin/api/route-profiles";
const SAVE = translate("admin.saveToDb");

/** 手元で直して送っていない全体があるか（パネルが出す状態）。 */
function panelState() {
  return screen.getByRole("button", { name: SAVE }).closest("[data-state]")?.getAttribute("data-state");
}

const NIGHT: RouteProfile = {
  name: "夜",
  short_label: null,
  description: "暗い道を避けます",
  published: true,
  cost_preference: { strength: 1.5, multipliers: {}, disabled_axes: [] },
  road_avoidance: {},
};

async function openWith(profiles: RouteProfile[]) {
  onSameOrigin("GET", PATH, () => Response.json({ profiles }));
  const user = userEvent.setup();
  render(<AdminPage />);
  await user.click(screen.getByRole("tab", { name: translate("admin.tabs.routeProfiles") }));
  await screen.findByRole("button", { name: SAVE });
  return user;
}

describe("AdminPage ひな形", () => {
  it("ひな形を消し、足したひな形の名前・略した名前・公開・負荷と道路の設定を直して保存すると、全体を1回で送る。断られたら理由を出し、直した全体を残して押し直せる", async () => {
    serveCostAxisCatalog();
    serveClientConfig(
      clientConfigResponse({
        road_classes: roadClassCatalog({
          avoidance: {
            levels: AVOIDANCE_LEVELS,
            sections: [{ key: "surface", label: "路面", short_label: null }],
            rows: [avoidanceRow("surface.gravel", "surface")],
          },
        }),
      }),
    );
    const user = await openWith([NIGHT, { ...NIGHT, name: "旧" }]);
    const edited = {
      profiles: [
        NIGHT,
        {
          name: "雨",
          short_label: "雨天",
          description: "",
          published: true,
          cost_preference: { ...STANDARD_COST_PREFERENCE, disabled_axes: ["vibration"] },
          road_avoidance: { "surface.gravel": "avoid" },
        },
      ],
    };
    const sent = onSameOrigin(
      "PUT",
      PATH,
      inTurn(Response.json({ detail: "プリセットが通りません（夜: 無い軸）" }, { status: 409 }), Response.json(edited)),
    );
    expect(screen.getByRole("button", { name: SAVE })).toBeDisabled();

    await user.click(
      within(screen.getAllByRole("listitem")[1]).getByRole("button", { name: translate("admin.routeProfiles.remove") }),
    );
    await user.click(screen.getByRole("button", { name: translate("admin.routeProfiles.add") }));
    const added = within(screen.getAllByRole("listitem")[1]);
    await user.clear(added.getByRole("textbox", { name: translate("admin.routeProfiles.name") }));
    await user.type(added.getByRole("textbox", { name: translate("admin.routeProfiles.name") }), "雨");
    await user.type(added.getByRole("textbox", { name: translate("admin.routeProfiles.shortLabel") }), "雨天");
    await user.click(added.getByRole("checkbox", { name: translate("admin.routeProfiles.publish", { name: "雨" }) }));
    await user.click(
      within(
        await added.findByRole("radiogroup", { name: translate("route.settings.axisScale", { axis: "振動" }) }),
      ).getByRole("radio", { name: DISABLED_LABEL }),
    );
    await user.click(added.getByRole("button", { name: /^路面/ }));
    await user.click(
      within(
        added.getByRole("radiogroup", { name: translate("route.hardFilter.scale", { label: "surface.gravel" }) }),
      ).getByRole("radio", { name: avoidanceLevelName("avoid") }),
    );
    expect(panelState()).toBe("unsaved");
    await user.click(screen.getByRole("button", { name: SAVE }));

    expect(await screen.findByText("プリセットが通りません（夜: 無い軸）")).toBeInTheDocument();
    expect(panelState()).toBe("unsaved");
    await user.click(screen.getByRole("button", { name: SAVE }));
    await waitFor(() => expect(panelState()).toBe("saved"));
    expect(sent.map(({ body }) => body)).toEqual([edited, edited]);
  });

  it("保存を待つ間に打った字は、保存が返ったあとも残り、保存していない全体として残る", async () => {
    serveCostAxisCatalog();
    serveClientConfig();
    const user = await openWith([NIGHT]);
    const held = heldReplies();
    onSameOrigin("PUT", PATH, held.reply);
    const description = screen.getByRole("textbox", { name: translate("admin.routeProfiles.description") });

    await user.type(description, "。");
    await user.click(screen.getByRole("button", { name: SAVE }));
    await user.type(description, "雨も");
    await held.answer(0, Response.json({ profiles: [{ ...NIGHT, description: "暗い道を避けます。" }] }));

    await waitFor(() => expect(screen.getByRole("button", { name: SAVE })).toBeEnabled());
    expect(description).toHaveValue("暗い道を避けます。雨も");
    expect(panelState()).toBe("unsaved");
  });
});
