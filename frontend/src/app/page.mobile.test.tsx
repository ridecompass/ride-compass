/**
 * `app/page.tsx`——トップページのスマホの地図の下の板。
 *
 * 見ること: 板が1枚で、生成の前は条件、候補が出たら候補の顔で出し、「条件を変える」「‹ 候補へ戻る」で顔が移ること・
 * 地図で地点を扱える間・全消去で条件の顔へ戻ること・候補を出せなかった理由は板でなく窓で出し、条件の顔のままのこと・
 * つまみ（押す・引く）と見出しの行の払いで段が変わること・中の段の間は地図の左下の俯瞰図を出さないこと。
 *
 * ここで見ないもの: ルートを収めるときに板を避けることは実寸が要るので`e2e/mobile-route-result.spec.ts`が見る。走行中のスマホの板は
 * `app/page.rideControl.test.tsx`が見る。
 *
 * 差し替えたもの: backend の応答（網の層）、位置情報の取得、地図の描画（`maplibre-gl`）。子の部品は本物を描く。
 */
import { act, fireEvent, screen, within } from "@testing-library/react";
import { translate } from "@/i18n/config";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { onBackend } from "@/testing/backendServer";
import { installGeolocation } from "@/testing/geolocation";
import {
  ELSEWHERE,
  FIRST,
  HERE,
  LOOP_CONDITIONS,
  clickMap,
  confirmClear,
  generate,
  marksAt,
  renderHome,
  serveHome,
  useMobileLayout,
} from "@/testing/homePage";
import { mapOnScreen } from "@/testing/maplibre";

vi.mock("maplibre-gl", () => import("@/testing/maplibre"));

let jobs: ReturnType<typeof serveHome>;

beforeEach(() => {
  jobs = serveHome();
});

const settingsBoard = () => screen.getByRole("region", { name: "ルート設定" });
const outcomeBoard = () => screen.getByRole("region", { name: "ルート結果" });
const grip = () => screen.getByRole("button", { name: "パネルを広げる" });

describe("スマホの板", () => {
  it("スマホでは板1枚に、生成の前は条件、候補が出たら候補を出し、「条件を変える」「‹ 候補へ戻る」で移る。地図で地点を扱えるのは条件の顔の条件タブの間だけ。全消去で条件の顔へ戻り、候補を出せなかった理由は窓で出して条件の顔のまま。出発地が仮の地点のまま押すと、窓を出さずに出発地の行へ導く", async () => {
    installGeolocation(null);
    useMobileLayout();
    const { user } = renderHome();
    // 現在地が取れないので、地図の印は出発地の1つだけ。
    const originMark = () => mapOnScreen().markers()[0];
    expect(screen.queryByRole("region", { name: "ルート結果" })).toBeNull();
    // 候補が無い間は、候補へ戻る口を出さない。
    expect(within(settingsBoard()).queryByRole("button", { name: "‹ 候補へ戻る" })).toBeNull();

    // 出発地が仮の地点のまま押すと、窓も出さず、別のタブを開いていても条件タブの出発地の行へ寄せ、置き方を言う。
    await user.click(within(settingsBoard()).getByRole("tab", { name: translate("route.settingsTabs.weights") }));
    await user.click(within(settingsBoard()).getByRole("button", { name: translate("route.generate.name") }));
    expect(screen.queryByRole("dialog", { name: "ルートを作れませんでした" })).toBeNull();
    expect(
      within(settingsBoard()).getByRole("tab", { name: translate("route.settingsTabs.generate") }),
    ).toHaveAttribute("aria-selected", "true");
    const originRow = within(settingsBoard()).getByRole("button", { name: "出発地 未設定" }).closest("li");
    expect(originRow).toHaveFocus();
    expect(originRow).toHaveAttribute("data-asked", "true");

    expect(originMark().draggable).toBe(true);
    await user.click(within(settingsBoard()).getByRole("tab", { name: translate("route.settingsTabs.weights") }));
    expect(originMark().draggable).toBe(false);
    await user.click(within(settingsBoard()).getByRole("tab", { name: translate("route.settingsTabs.generate") }));
    // 出発地へフォーカスを移すのは押したときだけで、ほかの地点から出発地を選び直しただけでは移さない。
    // 小窓は閉じてから地図を押す（開いている間に地図を押すと、閉じるだけで置かない）。
    await user.click(within(settingsBoard()).getByRole("button", { name: translate("route.pointList.addWaypoint") }));
    await user.click(within(settingsBoard()).getByRole("button", { name: /^出発地 / }));
    await user.keyboard("{Escape}");
    expect(within(settingsBoard()).getByRole("button", { name: /^出発地 / })).toHaveFocus();
    clickMap(HERE);
    jobs.respond([FIRST], LOOP_CONDITIONS);
    expect(await generate(user)).toMatchObject({ latitude: HERE.latitude, longitude: HERE.longitude });
    await screen.findByRole("region", { name: "ルート結果" });
    expect(screen.queryByRole("region", { name: "ルート設定" })).toBeNull();
    clickMap(ELSEWHERE);
    expect(marksAt(ELSEWHERE)).toEqual([]);

    await user.click(within(outcomeBoard()).getByRole("button", { name: "条件を変える" }));
    await user.click(within(settingsBoard()).getByRole("button", { name: "‹ 候補へ戻る" }));
    await user.click(within(outcomeBoard()).getByRole("button", { name: translate("route.outcome.clear") }));
    await confirmClear(user);
    expect(within(settingsBoard()).queryByRole("button", { name: "‹ 候補へ戻る" })).toBeNull();

    act(() => screen.getByRole("slider", { name: translate("route.routeForm.distance") }).focus());
    await user.keyboard("{ArrowRight}");
    jobs.respond([], LOOP_CONDITIONS, "起点の近くに道路データがありません");
    await generate(user);
    const empty = screen.getByRole("dialog", { name: "候補が見つかりませんでした" });
    expect(empty).toHaveAccessibleDescription("起点の近くに道路データがありません");
    await user.click(within(empty).getByRole("button", { name: "閉じる" }));
    expect(settingsBoard()).toBeInTheDocument();
  });

  it("つまみは押すと小と中が入れ替わり、引くと引いた向きの段へ決まって、引いたあとに届く押す出来事では変わらない。見出しの行を下へ払うと小へ戻る", async () => {
    useMobileLayout();
    const { user } = renderHome();
    expect(grip()).toHaveAttribute("aria-expanded", "false");

    await user.click(grip());
    expect(grip()).toHaveAttribute("aria-expanded", "true");
    await user.click(grip());
    expect(grip()).toHaveAttribute("aria-expanded", "false");

    fireEvent.pointerDown(grip(), { pointerId: 1, clientY: 500 });
    fireEvent.pointerMove(grip(), { pointerId: 1, clientY: 300 });
    fireEvent.pointerUp(grip(), { pointerId: 1, clientY: 300 });
    fireEvent.click(grip());
    expect(grip()).toHaveAttribute("aria-expanded", "true");

    const headerRow = within(settingsBoard()).getByRole("button", { name: translate("route.generate.name") });
    fireEvent.touchStart(headerRow, { touches: [{ clientX: 100, clientY: 100 }] });
    fireEvent.touchEnd(headerRow, { changedTouches: [{ clientX: 100, clientY: 200 }] });
    expect(grip()).toHaveAttribute("aria-expanded", "false");
  });

  it("スマホで板を中の段へ広げている間は、地図の左下の俯瞰図を出さず、小へ戻すと出す", async () => {
    onBackend("GET", "/api/weather/msm-grid", () =>
      Response.json({ times: [], latitude_step_deg: 0.05, longitude_step_deg: 0.0625, points: [] }),
    );
    useMobileLayout();
    const { user } = renderHome();
    await user.click(screen.getByRole("button", { name: "地図に出す情報" }));
    await user.click(screen.getByRole("checkbox", { name: "風" }));
    await user.keyboard("{Escape}");
    act(() => mapOnScreen().moveTo({ west: 139.68, south: 35.69, east: 139.72, north: 35.71 }, 12));
    await user.click(await screen.findByRole("button", { name: "俯瞰図を開く" }));
    expect(screen.getByRole("region", { name: "俯瞰図" })).toBeInTheDocument();

    await user.click(grip());
    expect(screen.queryByRole("region", { name: "俯瞰図" })).toBeNull();
    await user.click(grip());
    expect(await screen.findByRole("region", { name: "俯瞰図" })).toBeInTheDocument();
  });
});
