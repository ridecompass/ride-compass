/**
 * `app/layout.tsx`——どのページでも、アイコンだけの部品を長押し（マウスは重ねる）すると名前の吹き出しが出ること。
 *
 * 差し替えたもの: Next が組み立てるときにだけ動くもの（`next/font/google` の字体の読み込みと、要求から言語を引く
 * `NextIntlClientProvider`。辞書は `vitest.setup.ts` が `render` へ被せる）。
 *
 * ここで見ないもの: 吹き出しの出し方・消し方・出さない部品 → `components/UsageGuide/UsageTooltip.test.tsx`
 */
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";

import { translate } from "@/i18n/config";
import { onSameOrigin } from "@/testing/backendServer";

import AdminPage from "./admin/page";
import RootLayout from "./layout";

vi.mock("next/font/google", () => ({ Geist: () => ({ variable: "" }), Geist_Mono: () => ({ variable: "" }) }));
vi.mock("next-intl", async (original) => ({
  ...(await original<typeof import("next-intl")>()),
  NextIntlClientProvider: ({ children }: { children: ReactNode }) => children,
}));

it("管理画面のアイコンだけの部品（公開のチェック）にマウスを重ねると、名前の吹き出しを出す", async () => {
  onSameOrigin("GET", "/admin/api/route-profiles", () =>
    Response.json({
      profiles: [
        {
          name: "夜",
          description: "",
          published: true,
          cost_preference: { strength: 1, multipliers: {}, disabled_axes: [] },
          road_avoidance: {},
        },
      ],
    }),
  );
  render(
    <RootLayout params={Promise.resolve({})}>
      <AdminPage />
    </RootLayout>,
    { container: document },
  );
  await userEvent.click(screen.getByRole("tab", { name: translate("admin.tabs.routeProfiles") }));
  const name = translate("admin.routeProfiles.publish", { name: "夜" });

  fireEvent.pointerOver(await screen.findByRole("checkbox", { name }), { pointerType: "mouse" });

  expect(await screen.findByRole("tooltip")).toHaveTextContent(name);
});
