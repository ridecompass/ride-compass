/**
 * `RouteForm/RouteForm.tsx`——「ルート設定」の条件（ルートの形・距離の目標・地点の一覧）。
 *
 * 見るもの: 距離の目標の「指定なし」の押した状態と押して外すこと、周回の間は出さないこと、ルーラーで値を上げ外していた
 * 距離を決めること。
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
import { onBackend, serveClientConfig } from "@/testing/backendServer";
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

  it("ルーラーに触れると値を変えずに、1コマ動かすと隣の値を文字列のまま上げて、外していた距離を決める", async () => {
    const { setDistanceInput, setDistanceTargeted } = await renderDistance({
      distanceInput: "30",
      distanceTargeted: false,
    });

    fireEvent.pointerDown(distanceRuler());
    expect(setDistanceTargeted).toHaveBeenCalledExactlyOnceWith(true);
    expect(setDistanceInput).not.toHaveBeenCalled();

    act(() => distanceRuler().focus());
    await userEvent.keyboard("{ArrowRight}");
    expect(setDistanceInput).toHaveBeenCalledExactlyOnceWith("35");
    expect(setDistanceTargeted).toHaveBeenCalledTimes(2);
    expect(setDistanceTargeted).toHaveBeenNthCalledWith(2, true);
  });
});
