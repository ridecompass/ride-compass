/**
 * `app/page.tsx`——トップページの右上の方位磁針と拡大・縮小。
 *
 * 見ること: 方位磁針が地図の北を指し、開いたダイヤルで地図を回して北へ戻すこと（なぞる途中で閉じたら回さない）、塗っている
 * レンズの式が走行方位を読むときだけ連動と出すこと、＋・－の拡大・縮小と長押しの案内。
 *
 * 差し替えたもの: backend の応答（網の層）、位置情報の取得、地図の描画（`maplibre-gl`）。子の部品は本物を描く。
 */
import { act, fireEvent, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { serveCostAxisCatalog } from "@/testing/backendServer";
import { BEARING_FORMULA, TWO_COST_AXES } from "@/testing/costAxes";
import { renderHome, serveHome } from "@/testing/homePage";
import { mapOnScreen } from "@/testing/maplibre";
import { translate } from "@/i18n/config";

vi.mock("maplibre-gl", () => import("@/testing/maplibre"));

beforeEach(() => {
  serveHome();
});

describe("右上の方位磁針と拡大・縮小", () => {
  // 走る向きを渡すのは走行中だけなので、ルートの前は式の木が走行方位を読んでも、地図を回して塗りは変わらない。
  it("走っていない間は、塗っているレンズの式の木が走行方位の節を持っても、右上の方位磁針に連動の印を付けない", async () => {
    const ascent = TWO_COST_AXES.axes[0];
    serveCostAxisCatalog({
      ...TWO_COST_AXES,
      axes: [{ ...ascent, map_lens: { ...ascent.map_lens, formula: BEARING_FORMULA } }, ...TWO_COST_AXES.axes.slice(1)],
    });
    const { user } = renderHome();
    await user.click(screen.getByRole("button", { name: new RegExp(`^${translate("common.burdenPaint")}`) }));
    await user.click(await screen.findByRole("radio", { name: /登坂/ }));
    await user.keyboard("{Escape}");

    expect(
      screen.getByRole("button", { name: translate("map.navigation.compass") }).getAttribute("aria-description"),
    ).toBeNull();
  });

  it("右上の方位磁針は地図の北を指し、押すと開くダイヤルの輪をなぞる・矢印のキーで地図が回り、真ん中の針で北が上に戻る。＋・－で拡大・縮小する", async () => {
    const { user } = renderHome();
    const compass = screen.getByRole("button", { name: translate("map.navigation.compass") });
    const needleTurn = () => compass.querySelector<HTMLElement>("[style]")?.style.transform;

    act(() => mapOnScreen().rotateByHand(90));
    expect(needleTurn()).toBe("rotate(-90deg)");

    await user.click(compass);
    const dial = await screen.findByRole("slider", { name: translate("map.navigation.compass") });
    expect(dial).toHaveAttribute("aria-valuetext", "E 90°");
    dial.focus();
    await user.keyboard("{ArrowLeft}");
    expect(mapOnScreen().bearing()).toBe(85);
    // 輪の中心の真上から真右へ、時計回りに4分の1なぞると、指の下の方位が付いてくるよう地図は反時計回りに回る。
    const center = dial.getBoundingClientRect();
    const cx = center.left + center.width / 2;
    const cy = center.top + center.height / 2;
    fireEvent.pointerDown(dial, { clientX: cx, clientY: cy - 50 });
    fireEvent.pointerMove(window, { clientX: cx + 50, clientY: cy });
    fireEvent.pointerUp(window);
    expect(mapOnScreen().bearing()).toBe(355);
    expect(needleTurn()).toBe("rotate(-355deg)");
    await user.click(screen.getByRole("button", { name: translate("map.headingDial.resetNorth") }));
    expect(mapOnScreen().bearing()).toBe(0);
    await user.keyboard("{Escape}");

    const zoom = mapOnScreen().zoom();
    await user.click(screen.getByRole("button", { name: translate("map.navigation.zoomIn") }));
    expect(mapOnScreen().zoom()).toBe(zoom + 1);
    await user.click(screen.getByRole("button", { name: translate("map.navigation.zoomOut") }));
    expect(mapOnScreen().zoom()).toBe(zoom);
  });

  it("輪をなぞっている途中でダイヤルを閉じても、その後の指の動きで地図は回らない", async () => {
    const { user } = renderHome();
    await user.click(screen.getByRole("button", { name: translate("map.navigation.compass") }));
    const dial = await screen.findByRole("slider", { name: translate("map.navigation.compass") });
    const center = dial.getBoundingClientRect();
    fireEvent.pointerDown(dial, { clientX: center.left, clientY: center.top - 50 });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("slider", { name: translate("map.navigation.compass") })).toBeNull();
    fireEvent.pointerMove(window, { clientX: center.left + 50, clientY: center.top });
    expect(mapOnScreen().bearing()).toBe(0);
  });
});
