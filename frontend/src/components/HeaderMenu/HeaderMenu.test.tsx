/**
 * `components/HeaderMenu/HeaderMenu.tsx`——ヘッダーのメニュー（頭のアプリの名前と版・使い方を表示・初回の案内・走行ログとアカウント・利用規約・プライバシーポリシー・地図を描き直す・デバッグログの開閉）。
 *
 * 見るもの: メニューを開くと頭にアプリの名前と、フロントの版の口（`/api/version`）が返した版が出ること、「使い方を表示」を押すとメニューが閉じ、フォーカスが開くボタンへ戻ってから説明を見る状態に入る操作が上がること、
 * 「初回の案内をもう一度表示」を押すと案内を出す操作が上がってメニューが閉じること、「地図を描き直す」を押すと描き直しの操作が上がってメニューが閉じること、
 * デバッグログの項目がデバッグモードの間だけ出て、開閉の状態を名前で出し、押すとメニューが閉じてから開閉の操作が上がること、
 * 走行中の動作ログが端末にあるときだけ「走行中の動作ログをコピー」が出て、押すと記録を写すこと。
 *
 * メニューを開くと版を取りに行くので、どのテストも版の口の応答を与える。
 *
 * ここで見ないもの: デバッグモードそのもののON/OFF → `features/admin/DebugPanel/DebugPanel.tsx`（このメニューは呼び出し側から受け取るだけ）。
 * 説明を見る状態で部品の使い方が出ること → `components/UsageGuide/UsageGuide.test.tsx`（メニューのボタンの使い方の文は宣言）。
 * 「走行ログとアカウント」「利用規約」「プライバシーポリシー」の行き先——固定のリンクの宣言。
 * 版をどこから読むか → `app/api/version/route.test.ts`。走行中の動作ログの中身 → `lib/rideMetrics.test.ts`。
 */
import { translate } from "@/i18n/config";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { FrontendVersion } from "@/services/versionApi";
import { readRideMetrics, startRideMetrics, stopRideMetrics } from "@/lib/rideMetrics";
import { formatRideMetrics } from "@/lib/rideMetricsFormat";
import { onSameOrigin } from "@/testing/backendServer";

import HeaderMenu from "./HeaderMenu";

const LOCAL_VERSION: FrontendVersion = { commit: null, started_at: "2026-10-08T22:00:00Z" };

async function openMenu(props: Partial<React.ComponentProps<typeof HeaderMenu>> = {}, version = LOCAL_VERSION) {
  onSameOrigin("GET", "/api/version", () => Response.json(version));
  const onToggleDebugConsole = vi.fn();
  const onShowIntro = vi.fn();
  const onStartUsageGuide = vi.fn();
  const onRedrawMap = vi.fn();
  render(
    <HeaderMenu
      debugEnabled={false}
      debugConsoleOpen={false}
      onToggleDebugConsole={onToggleDebugConsole}
      onStartUsageGuide={onStartUsageGuide}
      onShowIntro={onShowIntro}
      onRedrawMap={onRedrawMap}
      {...props}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: translate("common.headerMenu.label") }));
  return { onToggleDebugConsole, onStartUsageGuide, onShowIntro, onRedrawMap };
}

describe("HeaderMenu", () => {
  it("「使い方を表示」を押すと、メニューが閉じてフォーカスが開くボタンへ戻ってから、説明を見る状態に入る操作が上がる", async () => {
    const { onStartUsageGuide } = await openMenu();
    let focusedAtStart: Element | null = null;
    onStartUsageGuide.mockImplementation(() => {
      focusedAtStart = document.activeElement;
    });

    await userEvent.click(screen.getByRole("button", { name: translate("common.headerMenu.usageGuide") }));

    expect(onStartUsageGuide).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: translate("common.headerMenu.usageGuide") })).not.toBeInTheDocument();
    expect(focusedAtStart).toBe(screen.getByRole("button", { name: translate("common.headerMenu.label") }));
  });

  it.each([
    [translate("common.headerMenu.intro"), "onShowIntro"],
    [translate("common.headerMenu.redrawMap"), "onRedrawMap"],
  ] as const)("「%s」を押すと、その操作（%s）が上がってメニューが閉じる", async (name, handler) => {
    const handlers = await openMenu();

    await userEvent.click(screen.getByRole("button", { name }));

    expect(handlers[handler]).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
  });

  describe("デバッグログ", () => {
    it("デバッグモードでなければ項目を出さない", async () => {
      await openMenu({ debugEnabled: false });

      expect(
        screen.queryByRole("button", { name: translate("common.headerMenu.debugConsole", { shown: "false" }) }),
      ).not.toBeInTheDocument();
    });

    it.each([
      [false, translate("common.headerMenu.debugConsole", { shown: "false" })],
      [true, translate("common.headerMenu.debugConsole", { shown: "true" })],
    ])("開いている（%s）かを名前で出し、押すとメニューが閉じてから開閉の操作が上がる", async (open, name) => {
      const { onToggleDebugConsole } = await openMenu({ debugEnabled: true, debugConsoleOpen: open });
      let menuShownAtToggle: boolean | null = null;
      onToggleDebugConsole.mockImplementation(() => {
        menuShownAtToggle = screen.queryByRole("button", { name }) !== null;
      });

      await userEvent.click(screen.getByRole("button", { name }));

      expect(onToggleDebugConsole).toHaveBeenCalledTimes(1);
      expect(menuShownAtToggle).toBe(false);
    });
  });

  it("走行中の動作ログが端末にあるときだけ「走行中の動作ログをコピー」を出し、押すと記録を写して写したことを名前で出す", async () => {
    await openMenu();
    expect(
      screen.queryByRole("button", { name: translate("common.headerMenu.rideMetrics", { copied: "false" }) }),
    ).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    startRideMetrics();
    stopRideMetrics();
    await userEvent.click(screen.getByRole("button", { name: translate("common.headerMenu.label") }));
    await userEvent.click(
      screen.getByRole("button", { name: translate("common.headerMenu.rideMetrics", { copied: "false" }) }),
    );

    expect(await navigator.clipboard.readText()).toBe(formatRideMetrics(readRideMetrics()!));
    expect(
      screen.getByRole("button", { name: translate("common.headerMenu.rideMetrics", { copied: "true" }) }),
    ).toBeInTheDocument();
  });

  it.each([
    ["9c2521ce0123456789abcdef0123456789abcdef", "9c2521ce"],
    [null, translate("common.headerMenu.localVersion")],
  ])("頭にアプリの名前と、版の口が返した版（%s）を出す", async (commit, identity) => {
    await openMenu({}, { commit, started_at: "2026-10-08T22:00:00Z" });

    const head = screen.getByText(translate("common.appName")).parentElement;
    await waitFor(() => expect(head).toHaveTextContent(identity));
  });
});
