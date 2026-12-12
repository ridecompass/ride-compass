/**
 * `app/page.tsx`——トップページのスマホの地図の下の板。
 *
 * 見ること: 板が1枚で、生成の前は条件、候補が出たら候補の顔で出し、「条件変更」「候補へ戻る」で顔が移ること・
 * 候補を出したあと条件を変えると作るボタンに印が付き、作り直すと新しい候補の板へ移り、作り直しをやめると条件の板に残ること・
 * 候補の板の上の行に「走行開始」を置き、その下の旅程の帯で条件を変えると、変えた札に印を付け、候補の板のまま作り直せること・
 * 地図で地点を扱える間・全消去で条件の顔へ戻ること・候補を出せなかった理由は板でなく窓で出し、条件の顔のままのこと・
 * 距離は旅程の距離の札で目盛りを開いて選ぶこと・目的地が決まるまで「ルート生成」を押せず、板の上の地図に目的地を置く案内を出すこと・
 * 閉じた段は旅程を横の帯で出し、札を押すとその部品だけを開き、経由地は件数の丸に畳み、帯の終わりにプリセットの名前を出すこと・
 * 開いた段でプリセットを選ぶと負荷と道路がまとめて替わり、変えるとカスタムになること・
 * 開いた段の間は地図の左下の全体図を出さないこと。閉じている間に候補が出たら開き、最後の段を開き直しても覚えていること
 * （閉じた板の見え方は CSS で決まるので、画面の撮影で見る）。
 *
 * ここで見ないもの: つまみと見出しの行の払いで段が変わること → `components/BottomSheet/BottomSheet.test.tsx`。ルートを収めるときに板を避けることは実寸が要るので`e2e/mobile-route-result.spec.ts`が見る。走行中のスマホの板は
 * `app/page.rideControl.test.tsx`が見る。
 *
 * 差し替えたもの: backend の応答（網の層）、位置情報の取得、地図の描画（`maplibre-gl`）。子の部品は本物を描く。
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { translate } from "@/i18n/config";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { onBackend, serveClientConfig } from "@/testing/backendServer";
import { clientConfigResponse } from "@/testing/clientConfig";
import { installGeolocation } from "@/testing/geolocation";
import {
  ELSEWHERE,
  FIRST,
  HERE,
  SECOND,
  candidateCards,
  LOOP_CONDITIONS,
  chooseShape,
  clickMap,
  clearAll,
  generate,
  marksAt,
  renderHome,
  serveHome,
  useMobileLayout,
  pointRowName,
} from "@/testing/homePage";
import { mapOnScreen } from "@/testing/maplibre";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";

/** 地点の呼び名。 */
const ORIGIN_NAME = translate("common.pin.origin");
/** 経由地の呼び名の、印の字を除いた頭。 */
const WAYPOINT_NAME = translate("common.pin.waypoint", { label: "" });
/** 距離のチップの名前（周回は1周の長さ、目的地へは距離）。 */
const chipName = (loop: boolean, value: string) =>
  translate("route.routeForm.distanceChip", { loop: String(loop), value });

vi.mock("maplibre-gl", () => import("@/testing/maplibre"));

let jobs: ReturnType<typeof serveHome>;

beforeEach(() => {
  jobs = serveHome();
});

const settingsBoard = () => screen.getByRole("region", { name: translate("route.settingsTabs.label") });
const outcomeBoard = () => screen.getByRole("region", { name: translate("route.outcome.list") });
const CHANGE_CONDITIONS = new RegExp(`^${translate("route.panels.changeConditions")}`);
const BACK_TO_OUTCOME = /^候補へ戻る/;
const grip = () => screen.getByRole("button", { name: translate("common.bottomSheet.handle") });
const boardLevel = (board: HTMLElement) => board.getAttribute("data-level");
/** つまみを下へ引いて、板を閉じる。 */
function pullGripDown() {
  fireEvent.pointerDown(grip(), { pointerId: 1, clientY: 500 });
  fireEvent.pointerMove(grip(), { pointerId: 1, clientY: 700 });
  fireEvent.pointerUp(grip(), { pointerId: 1, clientY: 700 });
}

describe("スマホの板", () => {
  it("スマホでは板1枚に、生成の前は条件、候補が出たら候補を出し、「条件変更」「候補へ戻る」で移る。地図で地点を扱えるのは条件の顔で条件を出している間だけ。全消去で条件の顔へ戻り、候補を出せなかった理由は窓で出して条件の顔のまま。出発地が仮の地点のまま押すと、窓を出さずに出発地の行へ導く", async () => {
    installGeolocation(null);
    useMobileLayout();
    const { user } = renderHome();
    // 現在地が取れないので、地図の印は出発地の1つだけ。
    const originMark = () => mapOnScreen().markers()[0];
    expect(screen.queryByRole("region", { name: translate("route.outcome.list") })).toBeNull();
    // 候補が無い間は、候補へ戻る口を出さない。
    expect(within(settingsBoard()).queryByRole("button", { name: BACK_TO_OUTCOME })).toBeNull();

    // 出発地が仮の地点のまま押すと、窓も出さず、出発地の行へ寄せ、置き方を言う（閉じた板からなら開く）。
    pullGripDown();
    expect(boardLevel(settingsBoard())).toBe("closed");
    await user.click(within(settingsBoard()).getByRole("button", { name: translate("route.generate.name") }));
    expect(screen.queryByRole("dialog", { name: translate("route.generation.noticeTitle.failed") })).toBeNull();
    const originRow = within(settingsBoard())
      .getByRole("button", { name: pointRowName(ORIGIN_NAME, translate("route.points.unset")) })
      .closest("li");
    expect(originRow).toHaveFocus();
    expect(originRow).toHaveAttribute("data-asked", "true");
    expect(boardLevel(settingsBoard())).toBe("open");

    // ほかのタブは「詳細設定」から開き、開いている間は地図で地点を扱わない。見出しの戻る口で条件へ戻る。
    expect(originMark().draggable).toBe(true);
    // 候補数は条件の顔には出さず、詳細設定の顔に名前つきで出す。
    const namedCount = {
      name: translate("route.generate.countNamedValue", { count: String(routeGenerateConfig.default_max_routes) }),
    };
    expect(within(settingsBoard()).queryByRole("button", namedCount)).not.toBeInTheDocument();
    await user.click(within(settingsBoard()).getByRole("button", { name: translate("route.routeForm.details") }));
    expect(originMark().draggable).toBe(false);
    expect(within(settingsBoard()).getByRole("button", namedCount)).toBeVisible();
    await user.click(
      within(settingsBoard()).getByRole("button", { name: translate("route.settingsTabs.backToGenerate") }),
    );
    expect(originMark().draggable).toBe(true);
    // 出発地へフォーカスを移すのは押したときだけで、ほかの地点から出発地を選び直しただけでは移さない。
    // 小窓は閉じてから地図を押す（開いている間に地図を押すと、閉じるだけで置かない）。
    await user.click(within(settingsBoard()).getByRole("button", { name: translate("route.pointList.addWaypoint") }));
    await user.click(
      within(settingsBoard()).getByRole("button", { name: new RegExp(`^${pointRowName(ORIGIN_NAME, "")}`) }),
    );
    await user.keyboard("{Escape}");
    expect(
      within(settingsBoard()).getByRole("button", { name: new RegExp(`^${pointRowName(ORIGIN_NAME, "")}`) }),
    ).toHaveFocus();
    clickMap(HERE);
    jobs.respond([FIRST], LOOP_CONDITIONS);
    expect(await generate(user)).toMatchObject({ latitude: HERE.latitude, longitude: HERE.longitude });
    await screen.findByRole("region", { name: translate("route.outcome.list") });
    expect(screen.queryByRole("region", { name: translate("route.settingsTabs.label") })).toBeNull();
    clickMap(ELSEWHERE);
    expect(marksAt(ELSEWHERE)).toEqual([]);

    await user.click(within(outcomeBoard()).getByRole("button", { name: CHANGE_CONDITIONS }));
    await user.click(within(settingsBoard()).getByRole("button", { name: BACK_TO_OUTCOME }));
    await clearAll(user, outcomeBoard());
    expect(within(settingsBoard()).queryByRole("button", { name: BACK_TO_OUTCOME })).toBeNull();

    await user.click(
      within(settingsBoard()).getByRole("button", { name: new RegExp(`^${chipName(true, "")}[0-9]+km$`) }),
    );
    act(() => screen.getByRole("slider", { name: translate("route.routeForm.loopLength") }).focus());
    await user.keyboard("{ArrowRight}");
    jobs.respond([], LOOP_CONDITIONS, "起点の近くに道路データがありません");
    await generate(user);
    const empty = screen.getByRole("dialog", { name: translate("route.generation.noticeTitle.empty") });
    expect(empty).toHaveAccessibleDescription("起点の近くに道路データがありません");
    await user.click(within(empty).getByRole("button", { name: translate("common.close") }));
    expect(settingsBoard()).toBeInTheDocument();
  });

  it("距離は旅程の距離の札で目盛りを開いて選ぶ。目的地は「指定なし」が入った形から始め、目盛りの左の「指定なし」を押すと札に距離が出る。目的地が決まるまで「ルート生成」を押せず、板のすぐ上の地図に目的地を置く案内を出し、地図を押すと目的地が置かれて案内が消える", async () => {
    useMobileLayout();
    const { user } = renderHome();
    const board = () => within(settingsBoard());
    const createRoute = () => board().getByRole("button", { name: translate("route.generate.name") });
    const noDistance = translate("route.routeForm.noDistance");
    const chip = (loop: boolean) => board().getByRole("button", { name: new RegExp(`^${chipName(loop, "")}`) });
    const loopLength = translate("route.routeForm.loopLength");

    await user.click(chip(true));
    expect(screen.getByRole("slider", { name: loopLength })).toBeInTheDocument();
    expect(createRoute()).toBeEnabled();
    await user.keyboard("{Escape}");

    // 目的地を置く案内は、板の外の地図の上に出る。
    const placeHint = () => within(document.querySelector<HTMLElement>(".app-map-pane")!).queryByRole("status");
    expect(placeHint()).not.toBeInTheDocument();

    await chooseShape(user, "destination");
    expect(createRoute()).toBeDisabled();
    expect(placeHint()).toBeInTheDocument();
    expect(chip(false)).toHaveAccessibleName(chipName(false, noDistance));
    await user.click(chip(false));
    await user.click(screen.getByRole("button", { name: noDistance }));
    expect(chip(false)).toHaveAccessibleName(new RegExp(`^${chipName(false, "")}[0-9]+km$`));
    await user.keyboard("{Escape}");

    // 目的地が無い間は、何も選ばずに地図を押すと目的地が置かれる。
    clickMap(ELSEWHERE);
    expect(createRoute()).toBeEnabled();
    expect(placeHint()).not.toBeInTheDocument();
  });

  it("ルートを作っている間は「キャンセル」を出し、押すと作るのをやめて backend へも伝え、作る前の条件の板に戻る", async () => {
    useMobileLayout();
    const { user } = renderHome();
    const cancel = { name: translate("route.generation.cancel") };
    jobs.keepRunning();

    await generate(user);
    await user.click(within(settingsBoard()).getByRole("button", cancel));

    await waitFor(() => expect(jobs.cancelled).toHaveLength(1));
    expect(within(settingsBoard()).queryByRole("button", cancel)).not.toBeInTheDocument();
    expect(within(settingsBoard()).getByRole("button", { name: translate("route.generate.name") })).toBeEnabled();
    expect(screen.queryByRole("region", { name: translate("route.outcome.list") })).not.toBeInTheDocument();
  });

  it("候補を出したあと条件を変えると作るボタンに印が付き、作り直すと新しい候補だけになり、作り直しで0件なら前の候補を残して作り直せなかったと窓で言い、作り直しをやめると条件の板に残る", async () => {
    useMobileLayout();
    const { user } = renderHome();
    jobs.respond([FIRST], LOOP_CONDITIONS);
    await generate(user);
    await user.click(
      await within(await screen.findByRole("region", { name: translate("route.outcome.list") })).findByRole("button", {
        name: CHANGE_CONDITIONS,
      }),
    );
    const board = () => within(settingsBoard());
    const remake = () => board().getByRole("button", { name: new RegExp(`^${translate("route.generate.name")}`) });
    const dirtyName = translate("route.generate.nameDirty", {
      dirty: translate("route.generation.conditionsDirty"),
    });
    const longerLoop = async () => {
      await user.click(board().getByRole("button", { name: new RegExp(`^${chipName(true, "")}`) }));
      act(() => screen.getByRole("slider", { name: translate("route.routeForm.loopLength") }).focus());
      await user.keyboard("{ArrowRight}");
      await user.keyboard("{Escape}");
    };
    expect(remake()).not.toHaveAccessibleName(dirtyName);

    await longerLoop();
    expect(remake()).toHaveAccessibleName(dirtyName);
    jobs.respond([FIRST, SECOND], LOOP_CONDITIONS);
    await user.click(remake());
    await screen.findByRole("region", { name: translate("route.outcome.list") });
    await waitFor(() => expect(candidateCards()).toHaveLength(2));

    await user.click(within(outcomeBoard()).getByRole("button", { name: CHANGE_CONDITIONS }));
    await longerLoop();
    jobs.respond([], LOOP_CONDITIONS, "条件に合う周回が見つかりませんでした");
    await user.click(remake());
    const notice = await screen.findByRole("dialog", { name: translate("route.generation.noticeTitle.remade") });
    expect(notice).toHaveAccessibleDescription("条件に合う周回が見つかりませんでした");
    await user.click(within(notice).getByRole("button", { name: translate("common.close") }));
    await user.click(board().getByRole("button", { name: BACK_TO_OUTCOME }));
    expect(candidateCards()).toHaveLength(2);

    await user.click(within(outcomeBoard()).getByRole("button", { name: CHANGE_CONDITIONS }));
    jobs.keepRunning();
    await user.click(remake());
    await user.click(board().getByRole("button", { name: translate("route.generation.cancel") }));
    await waitFor(() => expect(jobs.cancelled).toHaveLength(1));
    expect(screen.queryByRole("region", { name: translate("route.outcome.list") })).not.toBeInTheDocument();
    expect(remake()).toBeEnabled();
  });

  it("候補の板は、上の行に「条件変更」「クリア」と「走行開始」・右端の ⋮ を置き、カードの下は「区間ごとの負荷 ›」だけにする。上の行の下に生成の板と同じ旅程の帯を出し、札で条件を変えるとその札に印を付け、帯の下に「ルート生成」を出し（変えたことは隣の文が言うので、名前には足さない）、押すと候補の板のまま作り直す", async () => {
    useMobileLayout();
    const { user } = renderHome();
    jobs.respond([FIRST], LOOP_CONDITIONS);
    await generate(user);
    const board = within(await screen.findByRole("region", { name: translate("route.outcome.list") }));
    const list = board.getByRole("list", { name: translate("route.outcome.list") });
    const ride = board.getByRole("button", { name: translate("route.candidate.ride") });
    const chip = (name: string) =>
      board.getByRole("button", {
        name: new RegExp(`^${translate("conditions.bar.withValue", { name, value: "" })}`),
      });
    const speedChip = () => chip(translate("conditions.speed.name"));
    const remake = () => board.queryByRole("button", { name: new RegExp(`^${translate("route.generate.name")}`) });
    /** 画面の並び（上の行・帯・カード・カードの下の行）を、要素の前後で見る。 */
    const expectOrder = (...elements: HTMLElement[]) =>
      elements
        .slice(1)
        .forEach((element, i) =>
          expect(elements[i].compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(),
        );

    expectOrder(
      board.getByRole("button", { name: CHANGE_CONDITIONS }),
      board.getByRole("button", { name: translate("route.outcome.clear") }),
      ride,
      board.getByRole("button", { name: translate("common.moreMenu") }),
      chip(translate("conditions.departure.name")),
      speedChip(),
      list,
      board.getByRole("button", { name: new RegExp(`^${translate("route.difficulty.chart")}`) }),
    );
    expect(board.getAllByRole("button", { name: translate("route.candidate.ride") })).toHaveLength(1);
    expect(remake()).toBeNull();

    // 帯の札は、生成の板と同じく押した部品だけを開く。
    await user.click(speedChip());
    expect(speedChip()).toHaveAttribute("aria-expanded", "true");
    await user.click(
      await screen.findByRole("button", { name: translate("conditions.speed.typeLabel", { value: "20km/h" }) }),
    );
    const speed = screen.getByRole("spinbutton", { name: translate("conditions.speed.input") });
    await user.clear(speed);
    await user.type(speed, "25");
    await user.keyboard("{Escape}");
    expect(speedChip()).toHaveAttribute("data-changed", "true");
    expect(chip(translate("conditions.departure.name"))).not.toHaveAttribute("data-changed");
    expect(remake()).toHaveAccessibleName(translate("route.generate.name"));

    jobs.respond([FIRST, SECOND], LOOP_CONDITIONS);
    const before = jobs.submitted.length;
    await user.click(remake()!);
    await waitFor(() => expect(jobs.submitted).toHaveLength(before + 1));
    expect(jobs.submitted[before].body).toMatchObject({ assumed_speed_kmh: 25 });
    await waitFor(() => expect(candidateCards()).toHaveLength(2));
    expect(outcomeBoard()).toBeInTheDocument();
    expect(speedChip()).not.toHaveAttribute("data-changed");
    expect(remake()).toBeNull();
  });

  it("スマホで板を開いている間は、地図の左下の全体図を出さず、閉じると出す", async () => {
    onBackend("GET", "/api/weather/msm-grid", () =>
      Response.json({ times: [], latitude_step_deg: 0.05, longitude_step_deg: 0.0625, points: [] }),
    );
    useMobileLayout();
    const { user } = renderHome();
    pullGripDown();
    await user.click(screen.getByRole("button", { name: translate("map.overlay.listName") }));
    await user.click(screen.getByRole("checkbox", { name: "風" }));
    await user.keyboard("{Escape}");
    act(() => mapOnScreen().moveTo({ west: 139.68, south: 35.69, east: 139.72, north: 35.71 }, 12));
    await user.click(await screen.findByRole("button", { name: translate("map.overview.open") }));
    expect(screen.getByRole("region", { name: translate("map.overview.name") })).toBeInTheDocument();

    await user.click(grip());
    expect(screen.queryByRole("region", { name: translate("map.overview.name") })).toBeNull();
    await user.click(grip());
    expect(await screen.findByRole("region", { name: translate("map.overview.name") })).toBeInTheDocument();
  });

  it("閉じた段は旅程を横の帯で出し、札を押すとその部品だけを吹き出しで開く。経由地は閉じた段では件数の丸、開いた段では1件1行で出し、丸を押すと開く", async () => {
    useMobileLayout();
    const { user } = renderHome();
    const board = () => within(settingsBoard());
    const departure = () =>
      board().getByRole("button", { name: new RegExp(`^${translate("conditions.departure.name")}`) });
    const waypointCount = translate("route.pointList.waypointCount", { count: "1" });
    const waypointRow = () => board().queryByRole("button", { name: new RegExp(`^${WAYPOINT_NAME}\\S+ `) });

    pullGripDown();
    await user.click(departure());
    expect(departure()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(board().queryByRole("button", { name: waypointCount })).toBeNull();

    // 経由地を1つ置く（開いた段で行を足し、小窓を閉じてから地図を押す）。
    await user.click(grip());
    expect(boardLevel(settingsBoard())).toBe("open");
    await user.click(board().getByRole("button", { name: translate("route.pointList.addWaypoint") }));
    await user.keyboard("{Escape}");
    clickMap(ELSEWHERE);
    expect(waypointRow()).toBeInTheDocument();

    pullGripDown();
    expect(boardLevel(settingsBoard())).toBe("closed");
    await user.click(board().getByRole("button", { name: waypointCount }));
    expect(boardLevel(settingsBoard())).toBe("open");
    expect(waypointRow()).toBeVisible();
  });

  it("閉じた帯の終わりに今のプリセットの名前の札を出し、押すと一覧を開いて選べる。開いた段では「出発地へ戻る」の下に選び手を出す", async () => {
    serveClientConfig(
      clientConfigResponse({
        route_profiles: [
          {
            name: "夜",
            description: "",
            cost_preference: { strength: 1.5, multipliers: {}, disabled_axes: [] },
            road_avoidance: {},
          },
        ],
      }),
    );
    useMobileLayout();
    const { user } = renderHome();
    const board = () => within(settingsBoard());
    const picker = (name: string) =>
      board().findByRole("button", { name: translate("route.profilePicker.value", { name }) });
    pullGripDown();

    await user.click(await picker(translate("route.settings.standard")));
    await user.click(
      within(screen.getByRole("radiogroup", { name: translate("route.profilePicker.listName") })).getByRole("radio", {
        name: "夜",
      }),
    );
    expect(await picker("夜")).toBeVisible();

    await user.click(grip());
    const loopEnd = board().getByText(translate("route.pointList.backToOrigin"));
    expect(loopEnd.compareDocumentPosition(await picker("夜")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    jobs.respond([FIRST], LOOP_CONDITIONS);
    expect((await generate(user)).cost_preference).toEqual({ strength: 1.5, multipliers: {}, disabled_axes: [] });
  });

  it("板を閉じている間に候補が出たら開く。最後の段は開き直しても覚えている", async () => {
    useMobileLayout();
    const { user, unmount } = renderHome();
    pullGripDown();
    expect(boardLevel(settingsBoard())).toBe("closed");

    jobs.respond([FIRST], LOOP_CONDITIONS);
    await generate(user);
    await screen.findByRole("region", { name: translate("route.outcome.list") });
    expect(boardLevel(outcomeBoard())).toBe("open");
    expect(within(outcomeBoard()).getByRole("list", { name: translate("route.outcome.list") })).toBeInTheDocument();

    pullGripDown();
    expect(boardLevel(outcomeBoard())).toBe("closed");

    unmount();
    renderHome();
    expect(boardLevel(settingsBoard())).toBe("closed");
  });
});
