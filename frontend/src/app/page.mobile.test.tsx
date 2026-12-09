/**
 * `app/page.tsx`——トップページのスマホの地図の下の板。
 *
 * 見ること: 板が1枚で、生成の前は条件、候補が出たら候補の顔で出し、「条件を変える」「‹ 候補へ戻る」で顔が移ること・
 * 地図で地点を扱える間・全消去で条件の顔へ戻ること・候補を出せなかった理由は板でなく窓で出し、条件の顔のままのこと・
 * 目的地へは上の探す欄から小窓を開け、決まるまで「ルートを作る」を押せず理由を添えること・
 * 中の段の間は地図の左下の俯瞰図を出さないこと。板を閉じると候補の板は「このルートで走る」だけになり、閉じている間に候補が出たら
 * 小の段で開き、最後の段を開き直しても覚えていること（閉じた条件の板の見え方は CSS で決まるので、画面の撮影で見る）。
 *
 * ここで見ないもの: つまみと見出しの行の払いで段が変わること → `components/BottomSheet/BottomSheet.test.tsx`。ルートを収めるときに板を避けることは実寸が要るので`e2e/mobile-route-result.spec.ts`が見る。走行中のスマホの板は
 * `app/page.rideControl.test.tsx`が見る。
 *
 * 差し替えたもの: backend の応答（網の層）、位置情報の取得、地図の描画（`maplibre-gl`）。子の部品は本物を描く。
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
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
  clearAll,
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
const boardLevel = (board: HTMLElement) => board.getAttribute("data-level");
/** つまみを下へ引いて、板を1段下げる。 */
function pullGripDown() {
  fireEvent.pointerDown(grip(), { pointerId: 1, clientY: 500 });
  fireEvent.pointerMove(grip(), { pointerId: 1, clientY: 700 });
  fireEvent.pointerUp(grip(), { pointerId: 1, clientY: 700 });
}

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

    // 出発地が仮の地点のまま押すと、窓も出さず、出発地の行へ寄せ、置き方を言う。
    await user.click(within(settingsBoard()).getByRole("button", { name: translate("route.createRoute.name") }));
    expect(screen.queryByRole("dialog", { name: "ルートを作れませんでした" })).toBeNull();
    const originRow = within(settingsBoard()).getByRole("button", { name: "出発地 未設定" }).closest("li");
    expect(originRow).toHaveFocus();
    expect(originRow).toHaveAttribute("data-asked", "true");

    // ほかのタブは「詳しい条件」から開き、開いている間は地図で地点を扱わない。「基本」で条件へ戻る。
    expect(originMark().draggable).toBe(true);
    await user.click(within(settingsBoard()).getByRole("button", { name: translate("route.routeForm.details") }));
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

    await user.click(within(outcomeBoard()).getByRole("button", { name: /^条件を変える/ }));
    await user.click(within(settingsBoard()).getByRole("button", { name: "‹ 候補へ戻る" }));
    await clearAll(user, outcomeBoard());
    expect(within(settingsBoard()).queryByRole("button", { name: "‹ 候補へ戻る" })).toBeNull();

    act(() => screen.getByRole("slider", { name: translate("route.routeForm.loopLength") }).focus());
    await user.keyboard("{ArrowRight}");
    jobs.respond([], LOOP_CONDITIONS, "起点の近くに道路データがありません");
    await generate(user);
    const empty = screen.getByRole("dialog", { name: "候補が見つかりませんでした" });
    expect(empty).toHaveAccessibleDescription("起点の近くに道路データがありません");
    await user.click(within(empty).getByRole("button", { name: "閉じる" }));
    expect(settingsBoard()).toBeInTheDocument();
  });

  it("周回は長さを決めるかの印を出さず、目的地へ切り替えると「全体の長さを決める」の印を出す。目的地が決まるまで「ルートを作る」を押せず理由を添え、地図を押すと目的地が置かれ、探す欄から目的地の小窓を開ける", async () => {
    useMobileLayout();
    const { user } = renderHome();
    const createRoute = () =>
      within(settingsBoard()).getByRole("button", { name: translate("route.createRoute.name") });
    const lengthCheck = (length: "route.routeForm.loopLength" | "route.routeForm.routeLength") =>
      within(settingsBoard()).queryByRole("checkbox", {
        name: translate("route.routeForm.targetLength", { length: translate(length) }),
      });
    expect(createRoute()).toBeEnabled();
    expect(lengthCheck("route.routeForm.loopLength")).toBeNull();

    await user.click(within(settingsBoard()).getByRole("radio", { name: "目的地" }));
    expect(lengthCheck("route.routeForm.routeLength")).toBeInTheDocument();
    expect(createRoute()).toBeDisabled();
    expect(createRoute()).toHaveAttribute("aria-describedby");
    // 目的地へ切り替えたら、案内のとおり地図を押すと目的地が置かれる（出発地は動かない）。
    clickMap(ELSEWHERE);
    expect(createRoute()).toBeEnabled();
    expect(createRoute()).not.toHaveAttribute("aria-describedby");
    expect(within(settingsBoard()).getByRole("tabpanel", { name: "基本" })).toBeInTheDocument();

    await user.click(
      within(settingsBoard()).getByRole("button", {
        name: new RegExp(`^${translate("route.routeForm.destinationChange", { name: "" })}`),
      }),
    );
    expect(screen.getByRole("searchbox", { name: translate("route.search.input", { title: "目的地" }) })).toHaveFocus();
  });

  it("ルートを作っている間は出発の札に代えて「やめる」を出し、押すと作るのをやめて backend へも伝え、作る前の条件の板に戻る", async () => {
    useMobileLayout();
    const { user } = renderHome();
    const cancel = { name: translate("route.generation.cancel") };
    jobs.keepRunning();

    const departure = { name: translate("route.routeForm.departure", { name: "現在地" }) };
    await generate(user);
    expect(within(settingsBoard()).queryByRole("button", departure)).not.toBeInTheDocument();
    await user.click(within(settingsBoard()).getByRole("button", cancel));

    await waitFor(() => expect(jobs.cancelled).toHaveLength(1));
    expect(within(settingsBoard()).queryByRole("button", cancel)).not.toBeInTheDocument();
    expect(within(settingsBoard()).getByRole("button", { name: translate("route.createRoute.name") })).toBeEnabled();
    expect(screen.queryByRole("region", { name: "ルート結果" })).not.toBeInTheDocument();
    expect(within(settingsBoard()).getByRole("button", departure)).toBeInTheDocument();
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

  it("板を閉じている間に候補が出たら小の段で開き、閉じると候補の板は選んだ候補の「このルートで走る」だけになる。最後の段は開き直しても覚えている", async () => {
    useMobileLayout();
    const { user, unmount } = renderHome();
    pullGripDown();
    expect(boardLevel(settingsBoard())).toBe("closed");

    jobs.respond([FIRST], LOOP_CONDITIONS);
    await generate(user);
    await screen.findByRole("region", { name: "ルート結果" });
    expect(boardLevel(outcomeBoard())).toBe("small");
    expect(within(outcomeBoard()).getByRole("list", { name: "ルート結果" })).toBeInTheDocument();

    pullGripDown();
    expect(boardLevel(outcomeBoard())).toBe("closed");
    expect(within(outcomeBoard()).queryByRole("list", { name: "ルート結果" })).toBeNull();
    expect(within(outcomeBoard()).getByRole("button", { name: /このルートで走る/ })).toBeInTheDocument();

    unmount();
    renderHome();
    expect(boardLevel(settingsBoard())).toBe("closed");
  });
});
