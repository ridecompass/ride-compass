/**
 * 「保存」タブの「地点」（`SavedPlacesPanel.tsx`）——保存した地点を名前と辺りで並べ、「呼び出す」で選んだ役割の地点として置く。
 * 無ければ無いと出し、保存の仕方を(i)の奥に置く。
 *
 * ここで見ないもの:
 * - 地点の保存 → `PlaceSearch/PointSearch.saved.test.tsx`
 * - 呼び出した地点が条件に置かれ、条件タブへ移ること → `RouteForm/RouteForm.test.tsx`・`app/page.places.test.tsx`
 * - (i)の奥の文（書いた文をそのまま出す）
 * - 「消す」で確認の窓を開く形（一覧の部品 `SavedList/SavedList.tsx` が持つ。保存した設定が使う） → `SavedConditionsPanel/SavedConditionsPanel.test.tsx`
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { SavedPlace } from "@/features/route/savedPlaces";
import { translate } from "@/i18n/config";

import SavedPlacesPanel from "./SavedPlacesPanel";

const CAFE: SavedPlace = {
  kind: "facility",
  level: "point",
  name: "いつものカフェ",
  area: "文京区本駒込二丁目",
  latitude: 35.73,
  longitude: 139.75,
};
const HOME: SavedPlace = {
  kind: "facility",
  level: "point",
  name: "自宅",
  area: null,
  latitude: 35.75,
  longitude: 139.73,
};

const NOUN = translate("route.savedPlaces.noun");
const RECALL_HOME = { name: translate("route.savedList.recall", { name: "自宅" }) };
const HOME_MENU = { name: translate("route.savedPlaces.placeMenu", { name: "自宅" }) };

function renderPanel({ waypointsFull = false, loop = false }: { waypointsFull?: boolean; loop?: boolean } = {}) {
  const handlers = { onRecall: vi.fn(), onRemove: vi.fn() };
  render(<SavedPlacesPanel places={[CAFE, HOME]} waypointsFull={waypointsFull} loop={loop} {...handlers} />);
  return handlers;
}

describe("SavedPlacesPanel", () => {
  it("行の「消す」は、確認の窓を開かずにその地点を消す", async () => {
    const { onRemove } = renderPanel();

    await userEvent.click(
      screen.getByRole("button", { name: translate("route.savedList.remove", { name: CAFE.name }) }),
    );

    expect(onRemove).toHaveBeenCalledExactlyOnceWith(CAFE);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("保存した地点を名前と辺りで並べ、無ければ無いと出して保存の仕方を(i)に置く", () => {
    const props = { waypointsFull: false, loop: false, onRecall: () => {}, onRemove: () => {} };
    const { rerender } = render(<SavedPlacesPanel places={[CAFE, HOME]} {...props} />);
    const actions = `${translate("route.savedList.recallLabel")}${translate("route.savedList.removeLabel")}`;
    expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual([
      `${CAFE.name}${CAFE.area}${actions}`,
      `${HOME.name}${actions}`,
    ]);

    rerender(<SavedPlacesPanel places={[]} {...props} />);
    expect(screen.getByText(translate("route.savedList.empty", { noun: NOUN }))).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: new RegExp(`^${translate("route.savedList.howToSave", { noun: NOUN })}`) }),
    ).toBeInTheDocument();
  });

  it.each(["origin", "waypoint", "destination"] as const)(
    "「呼び出す」のメニューで%sの項目を押すと、その地点をその役割で置き、メニューを閉じる",
    async (role) => {
      const { onRecall, onRemove } = renderPanel();

      await userEvent.click(screen.getByRole("button", RECALL_HOME));
      const menu = screen.getByRole("dialog", HOME_MENU);
      await userEvent.click(
        within(menu).getByRole("button", { name: translate(`route.points.placing.${role}.label`) }),
      );

      expect(onRecall).toHaveBeenCalledExactlyOnceWith(role, HOME);
      expect(onRemove).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it.each([
    [{ waypointsFull: true }, "経由地が上限まで", "waypoint"],
    [{ loop: true }, "周回", "destination"],
  ] as const)("%sなら%sの項目だけを押せない", async (state, _, disabled) => {
    renderPanel(state);

    await userEvent.click(screen.getByRole("button", RECALL_HOME));
    const menu = screen.getByRole("dialog", HOME_MENU);

    expect(
      within(menu)
        .getAllByRole("button")
        .filter((item) => item.hasAttribute("disabled"))
        .map((item) => item.textContent),
    ).toEqual([translate(`route.points.placing.${disabled}.label`)]);
  });
});
