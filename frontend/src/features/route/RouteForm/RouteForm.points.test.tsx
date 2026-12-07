/**
 * `RouteForm/PointList.tsx`——「ルート設定」の条件タブの、周回か目的地かの2択と地点の縦の一覧。`RouteForm`の中に置かれる子なので、
 * `RouteForm`を描いて確かめる。
 *
 * 見るもの: 2択（選んでいる側と、押して上げる値）、地点の一覧（出発地・経由地・終点を通る順に並べ、周回の間の終点は押せない
 * 「出発地へ戻る」）、行を押すとその地点を選んで上げ、その地点を探す小窓を開くこと、行の✕で消すこと、「＋ 経由地」で目的地の手前に
 * 足す行を出し、✕でやめること・上限で押せないこと、行の「地図で置く」で小窓を開かずにその地点を選ぶこと、つまみを押さえて上下へ動かす並べ替えと、動かせない行。仮の出発地の置き方の文と、
 * 地図で置けない間は地図を案内しないこと。キーボードで小窓へ入って出られること、説明を見る状態の案内へ移っても小窓を閉じないこと。
 *
 * ここで見ないもの: 選んでいる地点をどう決めるか・並べ替えで地点の役割がどう変わるか →
 * `features/route/useGenerationConditions.points.test.ts`。小窓の中身 → `PlaceSearch/PointSearch.test.tsx`。
 * 生成を押したときに出発地の行を強調してフォーカスを移すこと・小窓を開いたまま地図を押すと閉じるだけで置かないこと →
 * `app/page.places.test.tsx`。
 *
 * 差し替えたもの: 辺りの口の応答（網の層）。辺り無しと答える。行の枠（テスト環境はレイアウトを持たない）。
 */
import { act, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { USAGE_GUIDE_ATTRIBUTE } from "@/components/UsageGuide/usageTarget";
import { translate } from "@/i18n/config";
import { onBackend, serveClientConfig } from "@/testing/backendServer";
import { DESTINATION, ORIGIN, button, openPointSearch, pointRows, renderForm, waypointsOf } from "@/testing/routeForm";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";

beforeEach(() => {
  window.localStorage.clear();
  onBackend("GET", "/api/place-area", () => Response.json({ area: null }));
  serveClientConfig();
});
afterEach(() => {
  vi.restoreAllMocks();
});

const CURRENT = translate("common.here");
const MAP_PLACED = translate("route.points.mapPlaced");
/** 地点の行の名前（地点の呼び名と置いた地点の名前）。 */
const row = (title: string, name: string) => translate("route.pointRow.name", { title, name });
const LOOP = translate("route.shape.loop");
const TO_DESTINATION = translate("route.shape.destination");
const ADD_WAYPOINT = translate("route.pointList.addWaypoint");

describe("RouteForm 周回か目的地か", () => {
  it.each([
    [true, LOOP, TO_DESTINATION, false],
    [false, TO_DESTINATION, LOOP, true],
  ] as const)(
    "周回か（%s）で「%s」を選んでいて、「%s」を押すと反対（%s）を上げる",
    async (loop, chosen, other, raised) => {
      const { setLoop } = renderForm({ loop });

      expect(screen.getByRole("radio", { name: chosen })).toHaveAttribute("aria-checked", "true");
      await userEvent.click(screen.getByRole("radio", { name: other }));

      expect(setLoop).toHaveBeenCalledExactlyOnceWith(raised);
    },
  );
});

describe("RouteForm 地点の一覧", () => {
  it.each([
    {
      label: "目的地",
      loop: false,
      rows: [row("出発地", CURRENT), row("経由地1", MAP_PLACED), row("目的地", MAP_PLACED)],
      end: false,
    },
    { label: "周回", loop: true, rows: [row("出発地", CURRENT), row("経由地1", MAP_PLACED)], end: true },
  ])("出発地・経由地・終点を通る順に並べる（$label の終点は押せない「出発地へ戻る」）", ({ loop, rows, end }) => {
    renderForm({ loop, waypoints: waypointsOf(1), destination: DESTINATION });

    expect(pointRows()).toEqual(rows);
    expect(screen.queryByText(translate("route.pointList.backToOrigin")) !== null).toBe(end);
  });

  it("行を押すとその地点を選んで上げ、その地点を探す小窓を開く", async () => {
    const { selectPoint } = renderForm({ waypoints: waypointsOf(2) });

    await openPointSearch("経由地2");

    expect(selectPoint).toHaveBeenCalledExactlyOnceWith({ role: "waypoint", index: 1 });
    await userEvent.keyboard("{Escape}");
    expect(button(row("経由地2", MAP_PLACED))).toHaveAttribute("aria-pressed", "true");
  });

  it.each([
    { title: "経由地1", raised: "removeWaypoint", args: [0] },
    { title: "目的地", raised: "clearDestination", args: [] },
  ] as const)("行の✕でその地点を消す: $title", async ({ title, raised, args }) => {
    const handlers = renderForm({ destination: DESTINATION, waypoints: waypointsOf(2) });

    await userEvent.click(button(translate("route.pointList.remove", { title })));

    expect(handlers[raised]).toHaveBeenCalledExactlyOnceWith(...args);
  });

  it("行の「地図で置く」は、小窓を開かずにその地点を選んで上げる", async () => {
    const { selectPoint } = renderForm({ waypoints: waypointsOf(1) });

    await userEvent.click(button(translate("route.pointRow.placeOnMap", { title: "経由地1" })));

    expect(selectPoint).toHaveBeenCalledExactlyOnceWith({ role: "waypoint", index: 0 });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(button(row("経由地1", MAP_PLACED))).toHaveAttribute("aria-pressed", "true");
  });

  it("地図で置けない間は、行の「地図で置く」を出さない", () => {
    renderForm({ waypoints: waypointsOf(1), placing: false });

    expect(
      screen.queryByRole("button", { name: translate("route.pointRow.placeOnMap", { title: "経由地1" }) }),
    ).toBeNull();
  });

  it("置いていない目的地は消せず、出発地の行には消す✕を出さない", () => {
    renderForm({ waypoints: waypointsOf(1) });

    expect(button(translate("route.pointList.remove", { title: "目的地" }))).toBeDisabled();
    expect(screen.queryByRole("button", { name: translate("route.pointList.remove", { title: "出発地" }) })).toBeNull();
  });
});

describe("RouteForm 経由地を足す", () => {
  it("「＋ 経由地」で目的地の手前に足す行を、小窓を開かずにほかの行と同じ操作で出し、行の✕でやめる", async () => {
    const { selectPoint } = renderForm({ waypoints: waypointsOf(1), destination: DESTINATION });

    await userEvent.click(button(ADD_WAYPOINT));

    expect(selectPoint).toHaveBeenLastCalledWith({ role: "waypoint", index: null });
    expect(screen.queryByRole("dialog")).toBeNull();
    const added = translate("route.points.newWaypoint");
    expect(button(translate("route.pointRow.placeOnMap", { title: added }))).toBeInTheDocument();
    expect(button(translate("route.search.findSaved", { title: added }))).toBeInTheDocument();
    expect(pointRows()).toEqual([
      row("出発地", CURRENT),
      row("経由地1", MAP_PLACED),
      row(added, translate("route.points.unset")),
      row("目的地", MAP_PLACED),
    ]);
    await userEvent.click(button(translate("route.pointList.cancelAdding")));
    expect(selectPoint).toHaveBeenLastCalledWith({ role: "origin" });
    expect(pointRows()).toHaveLength(3);
  });

  it("経由地を上限まで置いたあとは「＋ 経由地」を押せない", () => {
    renderForm({ waypoints: waypointsOf(routeGenerateConfig.max_waypoints) });

    expect(button(ADD_WAYPOINT)).toBeDisabled();
  });
});

describe("RouteForm 地点の並べ替え", () => {
  // 行の高さはテスト環境に無いレイアウトの実寸なので、テストが決める（高さ32・間0で、上から32ずつ）。
  function layOutRows() {
    const rows = [...document.querySelectorAll<HTMLElement>("[data-point-row]")];
    rows.forEach((row, index) =>
      vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, index * 32, 300, 32)),
    );
    return rows;
  }

  function drag(title: string, dy: number) {
    const rows = layOutRows();
    const handle = button(translate("route.pointList.move", { title }));
    const y = rows.findIndex((row) => row.contains(handle)) * 32 + 16;
    fireEvent.pointerDown(handle, { pointerId: 1, isPrimary: true, clientY: y });
    fireEvent.pointerMove(handle, { pointerId: 1, isPrimary: true, clientY: y + dy });
    fireEvent.pointerUp(handle, { pointerId: 1, isPrimary: true, clientY: y + dy });
  }

  it.each([
    {
      label: "経由地を先頭へ動かす",
      originLocated: true,
      destination: null,
      title: "経由地2",
      dy: -80,
      from: 2,
      to: 0,
    },
    {
      label: "目的地を間へ動かす",
      originLocated: true,
      destination: DESTINATION,
      title: "目的地",
      dy: -80,
      from: 3,
      to: 1,
    },
    {
      label: "経由地を空の目的地の席へ動かす",
      originLocated: true,
      destination: null,
      title: "経由地1",
      dy: 80,
      from: 1,
      to: 3,
    },
    {
      label: "仮の出発地の前へは入れない",
      originLocated: false,
      destination: null,
      title: "経由地2",
      dy: -80,
      from: 2,
      to: 1,
    },
  ])(
    "つまみを押さえたまま上下へ動かして離すと、その順へ動かすことを上げる: $label",
    ({ originLocated, destination, title, dy, from, to }) => {
      const { reorderPoints } = renderForm({ originLocated, destination, waypoints: waypointsOf(2) });

      drag(title, dy);

      expect(reorderPoints).toHaveBeenCalledExactlyOnceWith(from, to, ORIGIN);
    },
  );

  it.each([
    { label: "置いていない目的地", loop: false, originLocated: true, waypointCount: 2, title: "目的地" },
    { label: "仮の地点のままの出発地", loop: false, originLocated: false, waypointCount: 2, title: "出発地" },
    {
      label: "周回の間に、仮の出発地のほかに1つだけある経由地",
      loop: true,
      originLocated: false,
      waypointCount: 1,
      title: "経由地1",
    },
  ])("動かせない行のつまみは押せない: $label", ({ loop, originLocated, waypointCount, title }) => {
    renderForm({ loop, originLocated, waypoints: waypointsOf(waypointCount) });

    expect(button(translate("route.pointList.move", { title }))).toBeDisabled();
  });
});

describe("RouteForm 仮の出発地", () => {
  it.each([{ placing: true }, { placing: false }])(
    "出発地が仮の地点のままなら、名前の所で置き方を言い、地図で置けない間（$placing）は地図を案内しない",
    async ({ placing }) => {
      renderForm({ originLocated: false, placing });

      const howToPlace = translate("route.pointList.howToPlaceShort", { placing: String(placing) });
      const guide = translate("route.pointList.originPlaceholder", { howToPlace });
      expect(
        within(screen.getByRole("list", { name: translate("route.pointList.order") })).getByText(guide),
      ).toBeVisible();
      expect(pointRows()[0]).toBe(row("出発地", translate("route.points.unset")));
      await openPointSearch("出発地");
      expect(screen.queryByRole("button", { name: translate("route.search.onMap") }) !== null).toBe(placing);
    },
  );
});

describe("RouteForm 小窓のフォーカス", () => {
  it("キーボードで行から開くと小窓へ移って Tab で欄へ進め、閉じると押した行へ戻る", async () => {
    renderForm({ waypoints: waypointsOf(1) });
    const pressed = button(row("経由地1", MAP_PLACED));
    pressed.focus();

    await userEvent.keyboard("{Enter}");
    await userEvent.tab();
    await userEvent.tab();
    expect(
      screen.getByRole("searchbox", { name: translate("route.search.input", { title: "経由地1" }) }),
    ).toHaveFocus();

    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: translate("route.search.find", { title: "経由地1" }) })).toBeNull();
    expect(pressed).toHaveFocus();
  });

  it("説明を見る状態の案内へフォーカスが移っても、小窓を閉じない", async () => {
    renderForm({ waypoints: waypointsOf(1) });
    const guide = document.createElement("button");
    guide.setAttribute(USAGE_GUIDE_ATTRIBUTE, "");
    document.body.append(guide);
    await openPointSearch("経由地1");

    act(() => guide.focus());

    expect(
      screen.getByRole("dialog", { name: translate("route.search.find", { title: "経由地1" }) }),
    ).toBeInTheDocument();
    guide.remove();
  });
});
