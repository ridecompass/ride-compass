/**
 * `RouteForm/RouteForm.tsx`——「ルート設定」の条件（ルートの形・距離の目標・地点の一覧）。
 *
 * ここで見ないもの: 条件と「ルート生成」・候補の並び、詳細設定の板の開き方と、閉じても中身を外さないこと → `app/page.layout.test.tsx`。距離の札の名前と、
 * スマホの板での開き方 → `app/page.mobile.test.tsx`。
 * 書いた定数や受け取った値をそのまま渡すもの（今の値と km の表記・候補の距離の幅、(i)の奥の文）。
 * 周回か目的地かの2択と地点の一覧 → `RouteForm/RouteForm.points.test.tsx`。地点を探す小窓 → `PlaceSearch/PointSearch.test.tsx`。
 * ルーラーのドラッグ・横スクロール・押せない間の止め方 → `components/ui/Ruler/Ruler.test.tsx`。
 *
 * 差し替えたもの: 辺りの口の応答（網の層）。テストが応答を渡さなければ辺り無しと答える。
 */
import { act, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { beforeEach, describe, expect, it } from "vitest";

import { translate } from "@/i18n/config";
import { CLIENT_TUNING_IDS } from "@/lib/clientConfig";
import { onBackend, serveClientConfig } from "@/testing/backendServer";
import { clientConfigResponse } from "@/testing/clientConfig";
import { button, renderForm } from "@/testing/routeForm";

// 地点の一覧は置いた地点の辺りを引く。辺りを見ないテストには、辺り無しと答える（見るテストは後から応答を渡す）。
beforeEach(() => {
  onBackend("GET", "/api/place-area", () => Response.json({ area: null }));
  serveClientConfig();
});

/** 条件を描き、出発地の行の距離の札を押して距離の目標の部品を開く。 */
async function renderDistance(options: Parameters<typeof renderForm>[0]) {
  const handlers = renderForm(options);
  const chip = translate("route.routeForm.distanceChip", { loop: String(options?.loop ?? false), value: "" });
  await userEvent.click(screen.getByRole("button", { name: new RegExp(`^${chip}`) }));
  return handlers;
}

/** 目的地へ向かうときの距離の目標のルーラー。 */
function distanceRuler() {
  return screen.getByRole("slider", { name: translate("route.routeForm.routeLength") });
}

describe("RouteForm 距離の目標", () => {
  it.each([
    [true, false],
    [false, true],
  ] as const)(
    "決めているか（%s）の反対を「指定なし」の押した状態で出し、押すと反対を上げる",
    async (distanceTargeted, raised) => {
      const { setDistanceTargeted } = await renderDistance({ distanceTargeted });
      const toggle = button(translate("route.routeForm.noDistance"));

      expect(toggle).toHaveAttribute("aria-pressed", String(!distanceTargeted));
      await userEvent.click(toggle);

      expect(setDistanceTargeted).toHaveBeenCalledExactlyOnceWith(raised);
    },
  );

  it("周回の間は「指定なし」を出さない（周回はいつも長さを決める）", async () => {
    await renderDistance({ loop: true });

    expect(screen.queryByRole("button", { name: translate("route.routeForm.noDistance") })).toBeNull();
  });

  /** 距離の目標の(i)を開き、奥の説明の文を返す。 */
  async function openDistanceGuide(clientTuning: Record<string, number>) {
    serveClientConfig(clientConfigResponse({ client_tuning: clientTuning }));
    await renderDistance({ distanceInput: "30" });
    const info = translate("common.infoOf", { name: translate("route.routeForm.routeLength") });
    // (i)の名前は、開いているかを表す語を後ろに足す。
    await userEvent.click(screen.getByRole("button", { name: new RegExp(`^${info}`) }));
    // 距離の札の吹き出しの上に、(i)の吹き出しが後から開く。
    const dialogs = await screen.findAllByRole("dialog");
    return dialogs[dialogs.length - 1].textContent ?? "";
  }

  it("(i)の奥に、画面の設定が配る許容差を割合で書く", async () => {
    const tolerance = translate("route.routeForm.tolerance", { percent: "15" });
    expect(await openDistanceGuide({ [CLIENT_TUNING_IDS.distanceToleranceRatio]: 0.15 })).toContain(tolerance);
  });

  it("許容差が配られなければ、どの割合でも許容差を書かない", async () => {
    // 差し込む値の手前までの文で探し、既定の割合で書く壊れ方も落とす。
    const head = translate("route.routeForm.tolerance", { percent: "\0" }).split("\0")[0];
    expect(await openDistanceGuide({})).not.toContain(head);
  });

  it("ルーラーを1コマ動かすと、隣の値を文字列のまま上げ、外していた距離を決める", async () => {
    const { setDistanceInput, setDistanceTargeted } = await renderDistance({
      distanceInput: "30",
      distanceTargeted: false,
    });

    act(() => distanceRuler().focus());
    await userEvent.keyboard("{ArrowRight}");

    expect(setDistanceInput).toHaveBeenCalledExactlyOnceWith("35");
    expect(setDistanceTargeted).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("ルーラーに触れると、値を変えずに外していた距離を決める", async () => {
    const { setDistanceInput, setDistanceTargeted } = await renderDistance({
      distanceInput: "30",
      distanceTargeted: false,
    });

    fireEvent.pointerDown(distanceRuler());

    expect(setDistanceTargeted).toHaveBeenCalledExactlyOnceWith(true);
    expect(setDistanceInput).not.toHaveBeenCalled();
  });
});

describe("RouteForm 詳細設定の区画", () => {
  it.each([
    ["標準のままなら「標準」", 1, "route.settings.standard"],
    ["プリセットが配られていなくても、標準から変えれば「変更あり」", 1.5, "route.routeForm.detailsChanged"],
  ] as const)("%s と値を出す", async (_case, strength, valueKey) => {
    renderForm({ costPreference: { strength, multipliers: {}, disabled_axes: [] } });
    expect(
      await screen.findByRole("button", {
        name: translate("route.routeForm.detailsNamedValue", { value: translate(valueKey) }),
      }),
    ).toBeVisible();
  });
});
