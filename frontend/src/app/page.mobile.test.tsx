/**
 * `app/page.tsx`——トップページのスマホの地図の下の板。
 *
 * 見ること: 板が1枚で、生成の前は条件、候補が出たら候補の顔で出し、「条件変更」「候補へ戻る」で顔が移ること・
 * 候補を出したあと条件を変えると作るボタンに印が付き、作り直すと新しい候補の板へ移り、作り直しをやめると条件の板に残ること・
 * 候補の板の上の行に「走行開始」を置き、カードの下に獲得標高と負荷の1行を出し、その行を押すと板が開いてグラフを出し、板を閉じるとグラフも
 * 閉じること・条件を変える口は「条件変更」1つで、変えた間はその名前で知らせること・地図でルートの区間を押しても板の段は変わらないこと・
 * 詳細設定の窓と、道路の避け方を地図の色を見ながら選ぶ板を行き来すること・
 * 地点の検索の画面を開いている間に候補が出ても、検索の画面と打ちかけの文字が残ること・
 * 地図で地点を扱える間・全消去で条件の顔へ戻ること・候補を出せなかった理由は板でなく窓で出し、条件の顔のままのこと・
 * 距離は旅程の距離の札で目盛りを開いて選ぶこと・目的地が決まるまで「ルート生成」を押せず、板の上の地図に目的地を置く案内を出すこと・
 * 閉じた段は旅程を横の帯で出し、札を押すとその部品だけを開き、経由地は件数の丸に畳むこと・
 * 開いた段の間は地図の左下の全体図を出さないこと。候補の板は候補が出るたびに閉じた段から始まり、条件の板の最後の段は開き直しても覚えていること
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

import { heldReplies, onBackend, serveClientConfig } from "@/testing/backendServer";
import {
  AVOIDANCE_LEVELS,
  avoidanceLevelName,
  avoidanceRow,
  clientConfigResponse,
  roadClass,
  roadClassCatalog,
  roadMapLayer,
} from "@/testing/clientConfig";
import { ROAD_AVOIDANCE_ROLE, ROAD_LINE_SOURCE_ID } from "@/features/map/scene/groups/roadLines";
import { sceneLayerId } from "@/features/map/scene/sceneBuilders";
import { installGeolocation } from "@/testing/geolocation";
import {
  ELSEWHERE,
  FIRST,
  HERE,
  SECOND,
  candidateCards,
  LOOP_CONDITIONS,
  chooseShape,
  clickSegment,
  clearAll,
  generate,
  placeOnMap,
  renderHome,
  serveHome,
  useMobileLayout,
  pointRowName,
  DETAILS_TILE_NAME,
} from "@/testing/homePage";
import { mapOnScreen } from "@/testing/maplibre";
import { MAP_OVERLAY_GROUP_LABELS } from "@/lib/mapDisplay/overlayGroups";
import { formatPenalty } from "@/lib/routePenalty";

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
/** 道のりのグラフ（既定で畳んだ開け閉めのボタン。名前の後ろに獲得標高が続く）。 */
const PROFILE_CHART = new RegExp(`^${translate("route.profile.chart")}`);
const grip = () => screen.getByRole("button", { name: translate("common.bottomSheet.handle") });
const boardLevel = (board: HTMLElement) => board.getAttribute("data-level");
/** つまみを下へ引いて、板を閉じる。 */
function pullGripDown() {
  fireEvent.pointerDown(grip(), { pointerId: 1, clientY: 500 });
  fireEvent.pointerMove(grip(), { pointerId: 1, clientY: 700 });
  fireEvent.pointerUp(grip(), { pointerId: 1, clientY: 700 });
}

describe("スマホの板", () => {
  it("地点の検索の画面を開いて打っている間に候補が出ても、板は候補の顔へ移り、検索の画面と打ちかけの文字は残る", async () => {
    onBackend("GET", "/api/place-search", () => Response.json({ candidates: [] }));
    useMobileLayout();
    const { user } = renderHome();
    const held = heldReplies();
    jobs.answerWith(held.reply);
    await generate(user);
    await user.click(
      within(settingsBoard()).getByRole("button", { name: new RegExp(`^${pointRowName(ORIGIN_NAME, "")}`) }),
    );
    const searchBox = screen.getByRole("searchbox", { name: translate("route.search.input", { title: ORIGIN_NAME }) });
    await user.type(searchBox, "浅草");

    await held.answer(
      0,
      Response.json({
        status: "done",
        result: { routes: [FIRST], conditions: LOOP_CONDITIONS, no_candidates_reason: null },
      }),
    );

    // 全面の検索の画面の後ろは読み上げから隠れる。
    await screen.findByRole("region", { name: translate("route.outcome.list"), hidden: true });
    expect(
      screen.getByRole("dialog", { name: translate("route.search.find", { title: ORIGIN_NAME }) }),
    ).toBeInTheDocument();
    expect(searchBox).toHaveValue("浅草");
  });

  it("スマホでは板1枚に、生成の前は条件、候補が出たら候補を出し、「条件変更」「候補へ戻る」で移る。全消去で条件の顔へ戻り、候補を出せなかった理由は窓で出して条件の顔のまま。出発地が仮の地点のまま押すと、窓を出さずに出発地の行へ導く", async () => {
    installGeolocation(null);
    useMobileLayout();
    const { user } = renderHome();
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

    // 出発地へフォーカスを移すのは押したときだけで、ほかの地点から出発地を選び直しただけでは移さない。
    await user.click(within(settingsBoard()).getByRole("button", { name: translate("route.pointList.addWaypoint") }));
    await user.click(
      within(settingsBoard()).getByRole("button", { name: new RegExp(`^${pointRowName(ORIGIN_NAME, "")}`) }),
    );
    await user.keyboard("{Escape}");
    expect(
      within(settingsBoard()).getByRole("button", { name: new RegExp(`^${pointRowName(ORIGIN_NAME, "")}`) }),
    ).toHaveFocus();
    await placeOnMap(user, HERE, "origin");
    jobs.respond([FIRST], LOOP_CONDITIONS);
    expect(await generate(user)).toMatchObject({ latitude: HERE.latitude, longitude: HERE.longitude });
    await screen.findByRole("region", { name: translate("route.outcome.list") });
    expect(screen.queryByRole("region", { name: translate("route.settingsTabs.label") })).toBeNull();

    await user.click(within(outcomeBoard()).getByRole("button", { name: CHANGE_CONDITIONS }));
    await user.click(within(settingsBoard()).getByRole("button", { name: BACK_TO_OUTCOME }));
    await clearAll(user, outcomeBoard());
    expect(within(settingsBoard()).queryByRole("button", { name: BACK_TO_OUTCOME })).toBeNull();

    await user.click(
      within(settingsBoard()).getByRole("button", { name: new RegExp(`^${chipName(true, "")}[0-9]+km$`) }),
    );
    act(() => screen.getByRole("slider", { name: translate("route.routeForm.loopLength") }).focus());
    await user.keyboard("{ArrowRight}");
    // 吹き出しを開いている間の外の押しは閉じるだけなので、閉じてから作る。
    await user.keyboard("{Escape}");
    jobs.respond([], LOOP_CONDITIONS, "起点の近くに道路データがありません");
    await generate(user);
    const empty = screen.getByRole("dialog", { name: translate("route.generation.noticeTitle.empty") });
    expect(empty).toHaveAccessibleDescription("起点の近くに道路データがありません");
    await user.click(within(empty).getByRole("button", { name: translate("common.close") }));
    expect(settingsBoard()).toBeInTheDocument();
  });

  it("距離は旅程の距離の札で目盛りを開いて選ぶ。目的地は「指定なし」が入った形から始め、目盛りの左の「指定なし」を押すと札に距離が出る。目的地が決まるまで「ルート生成」を押せず、地図で押した所の小窓から目的地を置くと押せる", async () => {
    useMobileLayout();
    const { user } = renderHome();
    const board = () => within(settingsBoard());
    const createRoute = () => board().getByRole("button", { name: translate("route.generate.name") });
    const noDistance = translate("route.routeForm.noDistance");
    const chip = (loop: boolean) => board().getByRole("button", { name: new RegExp(`^${chipName(loop, "")}`) });
    const loopLength = translate("route.routeForm.loopLength");

    await user.click(chip(true));
    expect(screen.getByRole("slider", { name: loopLength })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(createRoute()).toBeEnabled();

    await chooseShape(user, "destination");
    expect(createRoute()).toBeDisabled();
    expect(chip(false)).toHaveAccessibleName(chipName(false, noDistance));
    await user.click(chip(false));
    await user.click(screen.getByRole("button", { name: noDistance }));
    await user.keyboard("{Escape}");
    expect(chip(false)).toHaveAccessibleName(new RegExp(`^${chipName(false, "")}[0-9]+km$`));

    await placeOnMap(user, ELSEWHERE, "destination");
    expect(createRoute()).toBeEnabled();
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
    const dirtyName = translate("route.generation.dirtyName", {
      name: translate("route.generate.name"),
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

  it("候補の板は、上の行に「条件変更」「クリア」と「走行開始」・右端の ⋮ を置き、その下にカード、その下に獲得標高と負荷の1行を出す。条件を変える口は「条件変更」だけで、候補を作ったときから条件を変えた間はその名前で変えたことを言う。1行を押すと板が開いてグラフを出し、板を閉じるとグラフも閉じ、地図のルートの区間を押しても閉じたまま", async () => {
    useMobileLayout();
    const { user } = renderHome();
    jobs.respond([FIRST], LOOP_CONDITIONS);
    await generate(user);
    const board = within(await screen.findByRole("region", { name: translate("route.outcome.list") }));
    const changeConditions = () => within(outcomeBoard()).getByRole("button", { name: CHANGE_CONDITIONS });
    const graph = () => within(outcomeBoard()).queryByRole("button", { name: PROFILE_CHART });
    const dirtyName = translate("route.generation.dirtyName", {
      name: translate("route.panels.changeConditions"),
      dirty: translate("route.generation.conditionsDirty"),
    });
    /** 画面の並び（上の行・カード・グラフ）を、要素の前後で見る。 */
    const expectOrder = (...elements: HTMLElement[]) =>
      elements
        .slice(1)
        .forEach((element, i) =>
          expect(elements[i].compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(),
        );

    expectOrder(
      changeConditions(),
      board.getByRole("button", { name: translate("route.outcome.clear") }),
      board.getByRole("button", { name: translate("route.candidate.ride") }),
      board.getByRole("button", { name: translate("common.moreMenu") }),
      board.getByRole("list", { name: translate("route.outcome.list") }),
      graph()!,
    );
    expect(board.queryByRole("button", { name: new RegExp(`^${translate("route.generate.name")}`) })).toBeNull();
    expect(changeConditions()).toHaveAccessibleName(translate("route.panels.changeConditions"));

    // 条件の顔で条件を変えて戻ると、「条件変更」が変えたことを言い、候補の板には作り直すボタンを出さない。
    await user.click(changeConditions());
    await user.click(within(settingsBoard()).getByRole("button", { name: new RegExp(`^${chipName(true, "")}`) }));
    act(() => screen.getByRole("slider", { name: translate("route.routeForm.loopLength") }).focus());
    await user.keyboard("{ArrowRight}");
    await user.keyboard("{Escape}");
    await user.click(within(settingsBoard()).getByRole("button", { name: BACK_TO_OUTCOME }));
    expect(changeConditions()).toHaveAccessibleName(dirtyName);
    expect(
      within(outcomeBoard()).queryByRole("button", { name: new RegExp(`^${translate("route.generate.name")}`) }),
    ).toBeNull();

    const chart = () => within(outcomeBoard()).queryByRole("slider", { name: PROFILE_CHART });
    expect(boardLevel(outcomeBoard())).toBe("closed");
    expect(graph()).toHaveTextContent(
      translate("route.profile.burdenTotal", { value: formatPenalty(FIRST.penalty.burden_seconds) }),
    );
    expect(chart()).toBeNull();

    await user.click(graph()!);
    expect(boardLevel(outcomeBoard())).toBe("open");
    expect(chart()).toBeVisible();

    pullGripDown();
    expect(boardLevel(outcomeBoard())).toBe("closed");
    expect(chart()).toBeNull();

    clickSegment(mapOnScreen().sourceFeatures("route-segments")[0], HERE);
    expect(
      await within(outcomeBoard()).findByRole("button", { name: translate("route.segment.showOnMap") }),
    ).toBeVisible();
    expect(boardLevel(outcomeBoard())).toBe("closed");
  });

  it("詳細設定は板の上の窓で開き、閉じると板は元の段のまま。道路の「避け方の色で表示」を押すと、窓を閉じて板に道路の行だけを出し、選ぶたびに地図の塗りが変わる。板はつまみで閉じて開き直せ、「詳細設定へ戻る」は窓へ、✕ は条件の板へ戻し、どちらも地図の色を元に戻す", async () => {
    serveClientConfig(
      clientConfigResponse({
        road_classes: roadClassCatalog({
          map_layers: [
            roadMapLayer("surface", {
              label: "路面",
              category: "roadCondition",
              classes: [roadClass("gravel", { label: "砂利" })],
            }),
          ],
          avoidance: {
            levels: AVOIDANCE_LEVELS,
            sections: [{ key: "surface", label: "路面" }],
            rows: [avoidanceRow("surface.gravel", "surface", { label: "砂利", default: "avoid" })],
          },
        }),
      }),
    );
    useMobileLayout();
    const { user } = renderHome();
    const detailsName = translate("route.routeForm.details");
    const detailsWindow = () => screen.queryByRole("dialog", { name: detailsName });
    const openWindow = () => user.click(within(settingsBoard()).getByRole("button", { name: DETAILS_TILE_NAME }));
    const showOnMap = () =>
      user.click(within(detailsWindow()!).getByRole("button", { name: translate("route.hardFilter.showOnMap") }));
    const roadsBoard = () => screen.queryByRole("region", { name: translate("route.hardFilter.showOnMap") });
    const close = (scope: HTMLElement) =>
      user.click(within(scope).getByRole("button", { name: translate("common.close") }));
    const paintId = sceneLayerId(ROAD_LINE_SOURCE_ID, ROAD_AVOIDANCE_ROLE);
    const painted = () => mapOnScreen().visibleLayerIds().includes(paintId);
    const level = boardLevel(settingsBoard());

    await openWindow();
    await close(detailsWindow()!);
    expect(detailsWindow()).toBeNull();
    expect(boardLevel(settingsBoard())).toBe(level);

    await openWindow();
    await showOnMap();
    expect(detailsWindow()).toBeNull();
    const roads = within(roadsBoard()!);
    expect(roads.getByRole("heading", { name: MAP_OVERLAY_GROUP_LABELS.road })).toHaveFocus();
    expect(roads.queryByRole("heading", { name: translate("route.settingsTabs.weights") })).toBeNull();
    await waitFor(() => expect(painted()).toBe(true));
    // 色の無い「通る」にすると地図の塗りが消え、避ける段に替えるとまた塗る。その間、板は出たまま。
    await user.click(roads.getByRole("button", { name: /^路面/ }));
    const choose = (key: Parameters<typeof avoidanceLevelName>[0]) =>
      user.click(roads.getByRole("radio", { name: avoidanceLevelName(key) }));
    await choose("pass");
    await waitFor(() => expect(painted()).toBe(false));
    await choose("exclude");
    await waitFor(() => expect(painted()).toBe(true));

    pullGripDown();
    expect(boardLevel(roadsBoard()!)).toBe("closed");
    expect(roads.queryByRole("button", { name: /^路面/ })).toBeNull();
    expect(painted()).toBe(true);
    await user.click(grip());
    expect(roads.getByRole("button", { name: /^路面/ })).toBeVisible();

    await user.click(
      roads.getByRole("button", { name: translate("route.detailsWindow.back", { details: detailsName }) }),
    );
    expect(roadsBoard()).toBeNull();
    expect(within(detailsWindow()!).getByRole("heading", { name: MAP_OVERLAY_GROUP_LABELS.road })).toHaveFocus();
    await waitFor(() => expect(painted()).toBe(false));

    await showOnMap();
    await close(roadsBoard()!);
    expect(detailsWindow()).toBeNull();
    expect(boardLevel(settingsBoard())).toBe(level);
    await waitFor(() => expect(painted()).toBe(false));

    // 地図の一覧で層を出し入れすると、一覧の設定を効かせるために色が外れるので、道路の行も閉じる。
    await openWindow();
    await showOnMap();
    await user.click(screen.getByRole("button", { name: translate("map.overlay.listName") }));
    await user.click(
      within(screen.getByRole("dialog", { name: translate("map.overlay.listName") })).getByRole("checkbox", {
        name: "路面",
      }),
    );
    await user.keyboard("{Escape}");
    expect(roadsBoard()).toBeNull();
    expect(settingsBoard()).toBeInTheDocument();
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
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(board().queryByRole("button", { name: waypointCount })).toBeNull();

    // 経由地を1つ置く。
    await placeOnMap(user, ELSEWHERE, "waypoint");
    expect(waypointRow()).toBeInTheDocument();

    pullGripDown();
    expect(boardLevel(settingsBoard())).toBe("closed");
    await user.click(board().getByRole("button", { name: waypointCount }));
    expect(boardLevel(settingsBoard())).toBe("open");
    expect(waypointRow()).toBeVisible();
  });

  it("候補の板は候補が出るたびに閉じた段から始まり、「条件変更」は条件の板を開く。条件の板の最後の段は開き直しても覚えている", async () => {
    useMobileLayout();
    const { user, unmount } = renderHome();
    pullGripDown();
    expect(boardLevel(settingsBoard())).toBe("closed");

    jobs.respond([FIRST], LOOP_CONDITIONS);
    await generate(user);
    await screen.findByRole("region", { name: translate("route.outcome.list") });
    await user.click(grip());
    expect(boardLevel(outcomeBoard())).toBe("open");

    await user.click(within(outcomeBoard()).getByRole("button", { name: CHANGE_CONDITIONS }));
    expect(boardLevel(settingsBoard())).toBe("open");
    pullGripDown();
    jobs.respond([SECOND], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(boardLevel(outcomeBoard())).toBe("closed"));

    unmount();
    renderHome();
    expect(boardLevel(settingsBoard())).toBe("closed");
  });
});
