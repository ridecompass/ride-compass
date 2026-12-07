/**
 * `RouteForm/RouteForm.tsx`——「ルート設定」区分の各タブの中身。「基本」タブ（ルートの形・距離の目標・地点の一覧）を
 * 描き、「要因」「道路」タブと「保存」タブの「設定」には受け取った中身を置き、「保存」タブの「地点」には保存した地点を並べる。
 *
 * ここで見ないもの: タブの列と選んだタブ、どのタブの中身が見えるか（スタイルで隠す）、呼び出した地点を選んで「基本」タブへ移ること
 * → `app/page.tsx`。
 * 書いた定数や受け取った値をそのまま渡すもの（今の値と km の表記・候補の距離の幅、(i)の奥の文）。
 * 呼び出した地点をどの役割で上げるか・周回の間に目的地にできないこと → `SavedPlacesPanel/SavedPlacesPanel.test.tsx`。
 * 周回か目的地かの2択と地点の一覧 → `RouteForm/RouteForm.points.test.tsx`。地点を探す小窓 → `PlaceSearch/PointSearch.test.tsx`。
 * ルーラーのドラッグ・横スクロール・押せない間の止め方 → `components/ui/Ruler/Ruler.test.tsx`。
 *
 * 差し替えたもの: 辺りの口の応答（網の層）。テストが応答を渡さなければ辺り無しと答える。
 */
import { act, cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it } from "vitest";

import { translate } from "@/i18n/config";
import { CLIENT_TUNING_IDS } from "@/lib/clientConfig";
import { onBackend, serveClientConfig } from "@/testing/backendServer";
import { clientConfigResponse } from "@/testing/clientConfig";
import { DESTINATION, button, renderForm, waypointsOf } from "@/testing/routeForm";
import { FACILITY_CANDIDATE as FACILITY } from "@/testing/routeFixtures";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";

// 地点の一覧は置いた地点の辺りを引く。辺りを見ないテストには、辺り無しと答える（見るテストは後から応答を渡す）。
beforeEach(() => {
  onBackend("GET", "/api/place-area", () => Response.json({ area: null }));
  serveClientConfig();
});

/** 距離の目標のルーラー。 */
function distanceRuler() {
  return screen.getByRole("slider", { name: translate("route.routeForm.distance") });
}

describe("RouteForm 距離の目標", () => {
  it.each([
    [true, false],
    [false, true],
  ] as const)(
    "決めているか（%s）を「距離を決める」の押した状態で出し、外している間はルーラーを動かせなくして、押すと反対を上げる",
    async (distanceTargeted, raised) => {
      const { setDistanceTargeted } = renderForm({ distanceTargeted });
      const toggle = button(translate("route.routeForm.targetDistance"));

      expect(toggle).toHaveAttribute("aria-pressed", String(distanceTargeted));
      expect(distanceRuler()).toHaveAttribute("tabindex", distanceTargeted ? "0" : "-1");
      await userEvent.click(toggle);

      expect(setDistanceTargeted).toHaveBeenCalledExactlyOnceWith(raised);
    },
  );

  /** 距離の目標の(i)を開き、奥の箇条書きの行を返す。 */
  async function openDistanceGuide(clientTuning: Record<string, number>) {
    serveClientConfig(clientConfigResponse({ client_tuning: clientTuning }));
    renderForm({ distanceInput: "30" });
    const info = translate("common.infoOf", { name: translate("route.routeForm.distance") });
    // (i)の名前は、開いているかを表す語を後ろに足す。
    await userEvent.click(screen.getByRole("button", { name: new RegExp(`^${info}`) }));
    return within(await screen.findByRole("dialog")).getAllByRole("listitem");
  }

  it("(i)の奥に、画面の設定が配る許容差を割合と今の目標での長さで書く", async () => {
    const withTolerance = await openDistanceGuide({ [CLIENT_TUNING_IDS.distanceToleranceRatio]: 0.15 });
    expect(withTolerance[0]).toHaveTextContent(
      translate("route.routeForm.tolerance", { percent: "15", distance: "30", km: "4.5" }),
    );
  });

  it("(i)の奥は、許容差が配られなければその行を出さない", async () => {
    const withTolerance = await openDistanceGuide({ [CLIENT_TUNING_IDS.distanceToleranceRatio]: 0.15 });
    const count = withTolerance.length;
    cleanup();
    expect(await openDistanceGuide({})).toHaveLength(count - 1);
  });

  it("ルーラーは5kmから上限まで5km刻みのコマを持ち、今の値のコマを選んでいる", () => {
    renderForm({ distanceInput: "30" });

    expect(distanceRuler()).toHaveAttribute(
      "aria-valuetext",
      translate("route.routeForm.distanceValue", { distance: "30" }),
    );
    expect(distanceRuler()).toHaveAttribute("aria-valuemax", String(routeGenerateConfig.max_distance_km / 5 - 1));
  });

  it("ルーラーを1コマ動かすと、隣の値を文字列のまま上げる", async () => {
    const { setDistanceInput } = renderForm({ distanceInput: "30" });

    act(() => distanceRuler().focus());
    await userEvent.keyboard("{ArrowRight}");

    expect(setDistanceInput).toHaveBeenCalledExactlyOnceWith("35");
  });
});

describe("RouteForm 文字の大きさ", () => {
  /** 要素に効く文字の大きさのトークン（自分か、いちばん近い祖先が書いたもの）。 */
  function fontSizeToken(element: HTMLElement): string | null {
    for (let node: HTMLElement | null = element; node !== null; node = node.parentElement) {
      const token = /text-\[length:var\((--font-size-[a-z]+)\)\]/.exec(node.className)?.[1];
      if (token !== undefined) return token;
    }
    return null;
  }

  it("距離の目標の値と、地点の行の名前を同じ文字の大きさで出す", () => {
    renderForm({ destination: DESTINATION, distanceInput: "30" });

    const points = within(screen.getByRole("list", { name: translate("route.pointList.order") }));
    const tokens = [
      screen.getByText(translate("route.routeForm.distanceValue", { distance: "30" })),
      points.getByText(translate("common.here")),
      points.getByText(translate("route.points.mapPlaced")),
    ].map(fontSizeToken);
    expect(tokens[0]).not.toBeNull();
    expect(new Set(tokens)).toEqual(new Set([tokens[0]]));
  });
});

describe("RouteForm 保存した地点を呼び出す", () => {
  /** 「保存」タブの「地点」で、保存した地点の「呼び出す」のメニューを開いて返す。 */
  async function openRecallMenu() {
    await userEvent.click(
      screen.getByRole("button", { name: translate("route.savedList.recall", { name: FACILITY.name }) }),
    );
    return screen.getByRole("dialog", { name: translate("route.savedPlaces.placeMenu", { name: FACILITY.name }) });
  }
  const savedPlaces = { places: [FACILITY], save: () => {}, remove: () => {} };

  it("経由地を上限まで置いたあとは「経由地に足す」を押せない", async () => {
    renderForm({ savedPlaces, waypoints: waypointsOf(routeGenerateConfig.max_waypoints) }, "saved");

    expect(
      within(await openRecallMenu()).getByRole("button", { name: translate("route.points.placing.waypoint.label") }),
    ).toBeDisabled();
  });
});

describe("RouteForm タブの中身", () => {
  /** 打った文字を自分の中に持つ中身（タブを切り替えて外れると消える）。 */
  function Draft({ name }: { name: string }) {
    const [text, setText] = useState("");
    return <input aria-label={name} value={text} onChange={(e) => setText(e.target.value)} />;
  }

  it("「要因」「道路」と「保存」の「設定」に受け取った中身を置き、タブを切り替えても外さない", async () => {
    const { showTab } = renderForm(
      {
        weightsPanel: <Draft name="難所の中身" />,
        exclusionsPanel: <Draft name="除外の中身" />,
        savedConditionsPanel: <Draft name="保存の中身" />,
      },
      "weights",
    );
    await userEvent.type(screen.getByRole("textbox", { name: "難所の中身" }), "動かした配分");
    showTab("exclusions");
    await userEvent.type(screen.getByRole("textbox", { name: "除外の中身" }), "外した種類");
    showTab("saved");
    await userEvent.type(screen.getByRole("textbox", { name: "保存の中身" }), "書きかけの名前");

    showTab("generate");
    showTab("weights");

    expect(screen.getByRole("textbox", { name: "難所の中身" })).toHaveValue("動かした配分");
    expect(screen.getByRole("textbox", { name: "除外の中身" })).toHaveValue("外した種類");
    expect(screen.getByRole("textbox", { name: "保存の中身" })).toHaveValue("書きかけの名前");
  });
});
