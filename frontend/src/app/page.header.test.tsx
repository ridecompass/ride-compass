/**
 * `app/page.tsx`——トップページのヘッダーとメニュー。
 *
 * 見ること: ヘッダーの「未取得」に並ぶ出所と「現在地に移動」の失敗（×で閉じる）、観測値の失敗の印を取り直しの間も保つこと、「現在地に移動」が
 * 出発地を変えずに地図を寄せて現在地に点を出すこと、メニューから入る使い方の説明とデバッグログ、閉じた初回の案内をメニューから出し直すこと。
 *
 * 差し替えたもの: backend の応答（網の層）、位置情報の取得、地図の描画（`maplibre-gl`）。子の部品は本物を描く。
 */
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setDebugEnabled } from "@/lib/debugLog";
import { SECOND_MS } from "@/lib/duration";
import refreshIntervals from "@/types/generated/refresh-intervals.json";
import { heldReplies, onBackend } from "@/testing/backendServer";
import { installGeolocation } from "@/testing/geolocation";
import { mapOnScreen } from "@/testing/maplibre";
import { ELSEWHERE, HERE, marksAt, placeOnMap, renderHome, serveHome } from "@/testing/homePage";
import { translate } from "@/i18n/config";

vi.mock("maplibre-gl", () => import("@/testing/maplibre"));

beforeEach(() => {
  serveHome();
});

afterEach(() => {
  setDebugEnabled(false);
});

describe("ヘッダーとメニュー", () => {
  it("ヘッダーの「未取得」に、現在地・画面の設定・警報の取れないものが並ぶ。「現在地に移動」が取れなければ地図の上に理由を出す", async () => {
    installGeolocation(null);
    onBackend("GET", "/api/client-config", () => Response.json({ detail: "失敗" }, { status: 502 }));
    onBackend("GET", "/api/weather/warnings", () => Response.json({ detail: "失敗" }, { status: 502 }));
    const { user } = renderHome();
    const here = translate("common.here");
    const config = translate("common.clientConfig.label");
    const jma = translate("conditions.warning.source.jma");
    const [before, after] = translate("conditions.warning.notFetchedLabel", {
      mark: translate("conditions.warning.notFetchedMark"),
      labels: "\u0000",
    }).split("\u0000");
    const missing = () => screen.getByRole("button", { name: new RegExp(`^${before}.*${after}$`) });
    await waitFor(() => expect(missing()).toHaveAccessibleName(new RegExp(`${here}.*${config}|${config}.*${here}`)));
    expect(missing()).not.toHaveAccessibleName(new RegExp(jma));

    await user.click(screen.getByRole("button", { name: translate("map.locate.label") }));
    // 時間でも地図に触れても消えず、×で閉じる。
    act(() => mapOnScreen().touch());
    const alert = screen.getByRole("alert");
    await user.click(within(alert.parentElement!).getByRole("button", { name: translate("common.close") }));
    expect(screen.queryByRole("alert")).toBeNull();

    await placeOnMap(user, HERE, "origin");
    await waitFor(() => expect(missing()).toHaveAccessibleName(new RegExp(jma)));
    expect(missing()).not.toHaveAccessibleName(new RegExp(here));
  });

  it("ヘッダーの観測値の失敗の印は、間隔ごとに取り直している間も出したままにする", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      onBackend("GET", "/api/weather/amedas", () => Response.json({ detail: "失敗" }, { status: 502 }));
      renderHome();
      const mark = () =>
        screen.queryByRole("button", {
          name: translate("conditions.weather.failedLabel", { mark: translate("conditions.warning.notFetchedMark") }),
        });
      await waitFor(() => expect(mark()).not.toBeNull());

      const held = heldReplies();
      onBackend("GET", "/api/weather/amedas", held.reply);
      act(() => vi.advanceTimersByTime(refreshIntervals.amedas_seconds * SECOND_MS));
      // 要求が届いても DOM は変わらないので、偽の`setInterval`の下でも確かめ直す`vi.waitFor`で待つ（testing-library の`waitFor`は
      // 確かめ直しに`setInterval`を使い、偽の時計の下では DOM が変わったときしか確かめ直さない）。
      await vi.waitFor(() => expect(held.arrived()).toBe(1));
      expect(mark()).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("「現在地に移動」は現在地を取り直して地図を寄せ、出発地は変えずに現在地に点を出す", async () => {
    const { user } = renderHome();
    await placeOnMap(user, ELSEWHERE, "origin");
    expect(marksAt(ELSEWHERE)).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: translate("map.locate.label") }));

    expect(marksAt(ELSEWHERE)).toHaveLength(1);
    expect(screen.getByRole("img", { name: translate("common.here") })).toBeInTheDocument();
    expect(marksAt(HERE).map(({ element }) => element.getAttribute("aria-label"))).toEqual([translate("common.here")]);
  });

  it("メニューから使い方の説明に入って×で抜け、デバッグログをメニューから開いてログの側から閉じられる", async () => {
    const { user } = renderHome();
    // 地図を開いたあとに入れる（代役の地図は基礎地図の道路を持たず、地図がそのことをデバッグログへ警告する）。
    act(() => setDebugEnabled(true));
    await user.click(screen.getByRole("button", { name: translate("common.headerMenu.label") }));
    await user.click(screen.getByRole("button", { name: translate("common.headerMenu.usageGuide") }));
    const endGuide = () =>
      screen.queryByRole("button", {
        name: translate("common.floatingPanel.closeOf", { title: translate("common.usageGuide.title") }),
      });
    await user.click(endGuide()!);
    expect(endGuide()).toBeNull();

    await user.click(screen.getByRole("button", { name: translate("common.headerMenu.label") }));
    await user.click(
      screen.getByRole("button", { name: translate("common.headerMenu.debugConsole", { shown: "false" }) }),
    );
    // ログの出し入れはメニューを開いたまま切り替わるので、メニューを閉じてからログを触る。
    await user.keyboard("{Escape}");
    const levelSelect = () => screen.queryByRole("combobox", { name: translate("common.debugConsole.level") });
    expect(levelSelect()).toBeInTheDocument();
    // 見出しの件数はログの数で変わるので、件数の所を数字なら何でもよい形にして閉じるボタンを引く。
    const title = translate("common.debugConsole.title", { visible: "#", total: "#" });
    const closeName = translate("common.floatingPanel.closeOf", { title }).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    await user.click(screen.getByRole("button", { name: new RegExp(`^${closeName.replaceAll("#", "\\d+")}$`) }));
    expect(levelSelect()).toBeNull();
  });
});
