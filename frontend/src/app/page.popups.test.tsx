/**
 * `app/page.tsx`——トップページのうち、地図の小窓。
 *
 * 見ること: 「ルートの候補」を開いていても、区間・道・地図の点のどれを押しても小窓は1つだけで、最後に押した物の中身を出すこと。「ルート設定」の条件や編集の間も、点は押すと開き、道は長押しで開き、近くに道が無ければ開いていた小窓を残すこと。
 * 点・区間はタップで開き、道はタップでは開かず、長押し（ここでは同じに受けるマウスの右ボタン）で、点の上でも、道の層を出していなくても押した所に近い
 * 道（backend の答え。地図が塗るコマの印で問い、古い印で断られたら開かずにコマの一覧を読み直す）を開き、道のタイルを読まずにその道の線を強調すること。
 * 名前の無い点も押すと種類の名前で並べ、重なった点と、束ねた代表点の中の点（名前の無い残りは数）は全部並べ、束ねた点は行を押して選ぶまで置けず、
 * 選ぶとその点の元データの鍵を出し、地点の情報を見せない層の点が重なっても名前のある点を出し、名前のある点が無ければ押した所の点を置けること。区間の中身から点を開くと区間へ戻れ、道へ
 * 入れ替えると区間の選びを外し、開ける物の無い所を押すと閉じること。マウスで押せる物を押すと待たずに開き、
 * 何も無い所を続けて2回押しても閉じないこと。地図の小窓と吹き出しは合わせて1つで、吹き出しを開くと地図の小窓を閉じること。
 *
 * ここで見ないもの: 区間の小窓の中身は`app/page.segmentPopup.test.tsx`が、ルートの近くの点の小窓（区間へ戻る）は`app/page.routePoints.test.tsx`が、何も無い所を押したときの
 * 地点の小窓は`app/page.map.test.tsx`が見る。触れた操作がタップか長押しか地図を動かす操作か（指の長押し・
 * ずらす・2本の指・ダブルタップ・流れている地図を止める）は`features/map/MapView/mapGestures.test.ts`が見る。
 *
 * 差し替えたもの: backend の応答（網の層）、位置情報の取得、地図の描画（`maplibre-gl`）。子の部品は本物を描く。
 */
import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { POINT_TILE_SOURCES } from "@/features/map/scene/groups/points";
import { sceneLayerId } from "@/features/map/scene/sceneBuilders";
import { mapDisplay } from "@/types/generated/mapDisplay";
import { roadFactRows } from "@/features/map/MapView/roadFacts";
import regionTileConfig from "@/types/generated/region-tile-config.json";
import { heldReplies, onBackend } from "@/testing/backendServer";
import { TAP_CONFIRM_MS } from "@/features/map/MapView/tapConfirm";
import {
  ELSEWHERE,
  FIRST,
  HERE,
  SECOND,
  LOOP_CONDITIONS,
  candidateCards,
  clickMap,
  clickSegment,
  doubleClickMap,
  generate,
  rightClickMap,
  marksAt,
  renderHome,
  selectedSectionOnMap,
  serveHome,
  serveRoadsAt,
  spotButton,
  openOverlayList,
} from "@/testing/homePage";
import { mapOnScreen, type PointedFeature } from "@/testing/maplibre";
import { inspectorResult } from "@/testing/roadInspector";
import { settle } from "@/testing/settle";
import { WIDE_TIME_FRAMES } from "@/testing/timeFrames";
import { translate } from "@/i18n/config";

vi.mock("maplibre-gl", () => import("@/testing/maplibre"));

let jobs: ReturnType<typeof serveHome>;

beforeEach(() => {
  jobs = serveHome();
});

describe("地図の小窓", () => {
  const supplyPoint = (properties: Record<string, unknown>): PointedFeature => ({
    layer: sceneLayerId(POINT_TILE_SOURCES.poi.sourceId, "supply_poi"),
    properties,
    geometry: { type: "Point", coordinates: [ELSEWHERE.longitude, ELSEWHERE.latitude] },
  });
  const shop = supplyPoint({ name: "角の店", kind: "convenience" });
  const cafe = supplyPoint({ name: "峠の茶屋", kind: "cafe" });
  const toilet = supplyPoint({ kind: "toilets" });
  const header = (name: string) => screen.queryByRole("group", { name });
  const pointPopup = () => header(translate("map.popup.pointHeader"))!.parentElement!;
  /** 点の小窓の一覧に並べた、名前のある点（押して選ぶ）の名前。 */
  const pointPopupNames = () =>
    within(within(pointPopup()).getByRole("list"))
      .getAllByRole("button")
      .map((button) => button.textContent);

  /** 補給の点を地図に出し、「ルートの候補」を開いたまま、ルートの区間の小窓を開く。 */
  async function openSegmentPopup() {
    const { user } = renderHome();
    await openOverlayList(user);
    await user.click(screen.getByRole("checkbox", { name: "補給・休憩" }));
    await user.keyboard("{Escape}");
    jobs.respond([FIRST], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    const [drawnSegment] = mapOnScreen().sourceFeatures("route-segments");
    clickSegment(drawnSegment, HERE);
    expect(header(translate("route.segment.header"))).toBeInTheDocument();
    return user;
  }

  it("「ルートの候補」を開いたままでも点を押すと点の小窓を出して押した点に印を置き、区間の中身から開くと区間へ戻れ、名前の無い点も種類の名前で並べ、重なった点と束ねた代表点の中身（名前の無い残りは数）を全部並べ、何も無い所を押すと閉じる", async () => {
    const user = await openSegmentPopup();

    // 区間の中身から点を開くと、区間の選びを残し、「区間」で区間の中身へ戻れる。マウスで押せる物を押すと、時計を進めずに開く（何も無い所の
    // 押しだけを、ダブルタップの1回目でないと確かめるまで待つ）。何も無い所を続けて2回押しても（地図の拡大）、小窓は閉じない。
    act(() => mapOnScreen().click(ELSEWHERE, [shop]));
    expect(await screen.findByRole("button", { name: "角の店" })).toBeInTheDocument();
    expect(
      mapOnScreen()
        .sourceFeatures("road-inspected")
        .map((feature) => feature.geometry),
    ).toEqual([{ type: "Point", coordinates: [ELSEWHERE.longitude, ELSEWHERE.latitude] }]);
    doubleClickMap(HERE);
    expect(screen.getByRole("button", { name: "角の店" })).toBeInTheDocument();
    // 確かめを待つ押しのすぐあとに別の所を押すと、後の押しだけを受ける（先に押した何も無い所で、後に開いた小窓を閉じない）。
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    act(() => {
      mapOnScreen().click(HERE);
      mapOnScreen().click(ELSEWHERE, [shop]);
      vi.advanceTimersByTime(TAP_CONFIRM_MS);
    });
    vi.useRealTimers();
    expect(screen.getByRole("button", { name: "角の店" })).toBeInTheDocument();
    expect(selectedSectionOnMap()).toHaveLength(1);
    await user.click(
      within(header(translate("map.popup.pointHeader"))!).getByRole("button", {
        name: translate("common.mapPopup.backToSegment"),
      }),
    );
    expect(header(translate("route.segment.header"))).toBeInTheDocument();

    // 重なった点は全部並べ、名前の無い点は種類の名前で並べる（名前の無い点は選べない）。
    clickMap(ELSEWHERE, [toilet, shop, cafe]);
    await waitFor(() => expect(pointPopupNames()).toEqual(["角の店", "峠の茶屋"]));
    expect(within(pointPopup()).getByText(/^トイレ/, { selector: "li" })).toBeInTheDocument();
    // 名前の無い点だけの小窓も、上の帯に種類を出す。
    clickMap(ELSEWHERE, [toilet]);
    await waitFor(() => expect(header(translate("map.popup.pointHeader"))).toHaveTextContent(/トイレ$/));
    // 束ねた代表点は、中の名前のある店を1行ずつ、名前を並べなかった残りを「ほか」の数の1行で並べる。
    clickMap(ELSEWHERE, [
      supplyPoint({
        name: "角の店",
        kind: "convenience",
        [mapDisplay.point.countProperty]: 4,
        [mapDisplay.point.membersProperty]: JSON.stringify([
          ["角の店", ELSEWHERE.longitude, ELSEWHERE.latitude, "overture_place/1"],
          ["駅前の店", ELSEWHERE.longitude + 0.0001, ELSEWHERE.latitude, "overture_place/2"],
        ]),
      }),
    ]);
    await waitFor(() => expect(pointPopupNames()).toEqual(["角の店", "駅前の店"]));
    expect(
      within(pointPopup()).getByText(translate("common.mapPopup.facilityRest", { count: 2 }), { exact: false }),
    ).toBeInTheDocument();
    // ルートを作った後は出発・経由・目的に置けず、保存だけを出す。束ねた点は、行を押して選ぶまで保存できず、選んで元データの欄を開くと、その点の元データの鍵を出す。
    expect(
      within(screen.getByRole("group", { name: translate("map.popup.spotActions") })).getAllByRole("button"),
    ).toEqual([spotButton("save")]);
    expect(spotButton("save")).toBeDisabled();
    await user.click(within(pointPopup()).getByRole("button", { name: "駅前の店" }));
    expect(spotButton("save")).toBeEnabled();
    await user.click(within(pointPopup()).getByRole("button", { name: translate("map.popup.sourceKey") }));
    expect(within(pointPopup()).getByText("overture_place/2")).toBeInTheDocument();

    clickMap(ELSEWHERE);
    await settle();
    expect(header(translate("map.popup.pointHeader"))).toBeNull();
  });

  it("地点の情報を見せない層の点（信号）が先に重なっても名前のある店を題と一覧に出し、名前のある点が無ければ押した所の点を置け、添える語の無い行は出さない", async () => {
    const { user } = renderHome();
    // 信号は縮尺15から描く層。
    act(() => mapOnScreen().moveTo({ west: 139.71, south: 35.64, east: 139.73, north: 35.66 }, 16));
    await openOverlayList(user);
    for (const name of ["信号・一時停止", "補給・休憩"]) await user.click(screen.getByRole("checkbox", { name }));
    await user.keyboard("{Escape}");
    const signal = {
      ...supplyPoint({ kind: "traffic_signals" }),
      layer: sceneLayerId(POINT_TILE_SOURCES.poi.sourceId, "stop_poi"),
    };

    clickMap(ELSEWHERE, [signal, shop]);
    await waitFor(() => expect(pointPopupNames()).toEqual(["角の店"]));
    expect(header(translate("map.popup.pointHeader"))).toHaveTextContent("コンビニ");
    expect(spotButton("destination")).toBeEnabled();
    clickMap(ELSEWHERE);
    clickMap(ELSEWHERE, [signal, toilet]);
    await waitFor(() => expect(spotButton("destination")).toBeEnabled());
    // 添える語（別の種類・数・位置）の無い名前の無い点は、上の帯の種類と同じことしか言えないので、空の行を出さない。
    expect(within(pointPopup()).queryByRole("listitem")).toBeNull();
  });

  it("道は長押しで、点の上でも押した所に近い道（backend の答え）を開いて区間の選びを外し、その道の線を強調し、タップでは開かず、近くに道の無い所では開かない", async () => {
    const asked = serveRoadsAt([ELSEWHERE]);
    // 道の小窓は開いたら道の事実を取りに行く。
    onBackend("POST", "/api/region/road-inspector", () => Response.json(inspectorResult()));
    const user = await openSegmentPopup();

    rightClickMap(ELSEWHERE, [toilet]);
    expect(await screen.findByRole("group", { name: translate("map.roadInspector.header") })).toBeInTheDocument();
    expect(header(translate("route.segment.header"))).toBeNull();
    // 道の事実は区間の小窓と同じタブで見せ、ルートで決まる負荷のタブは出さない。
    expect((await screen.findAllByRole("tab")).map((tab) => tab.textContent)).toEqual([
      translate("route.segment.tab.elevation"),
      translate("route.segment.tab.road"),
      translate("route.segment.tab.regulation"),
    ]);
    // 題は道の名前だけにし、路面等の事実は「道路」のタブの区分の下に並べる。
    const facts = roadFactRows({});
    expect(header(translate("map.roadInspector.header"))).not.toHaveTextContent(facts[0].value);
    await user.click(screen.getByRole("tab", { name: translate("route.segment.tab.road") }));
    expect(
      within(screen.getByRole("tabpanel"))
        .getAllByRole("term")
        .map((term) => [term.textContent, term.nextElementSibling?.textContent]),
    ).toEqual(facts.map((fact) => [fact.label, fact.value]));
    // 小窓の層の行（地図の線の色）は、地図が今塗っている路面タイルのコマの値で backend が求める。
    expect(asked.at(-1)?.body).toMatchObject({ frame: WIDE_TIME_FRAMES.road_surface[0].key });
    expect(
      mapOnScreen()
        .sourceFeatures("road-inspected")
        .map((feature) => feature.geometry),
    ).toEqual([
      {
        type: "LineString",
        coordinates: [
          [ELSEWHERE.longitude, ELSEWHERE.latitude],
          [ELSEWHERE.longitude + 0.001, ELSEWHERE.latitude],
        ],
      },
    ]);
    expect(selectedSectionOnMap()).toEqual([]);

    // 道はタップでは開かない（近くに道があっても、開ける物の無い所をタップすると閉じる）。
    clickMap(ELSEWHERE);
    await settle();
    expect(header(translate("map.roadInspector.header"))).toBeNull();

    // 近くに道の無い所を長押ししても開かない。
    rightClickMap(HERE);
    await settle();
    expect(header(translate("map.roadInspector.header"))).toBeNull();
    expect(mapOnScreen().sourceFeatures("road-inspected")).toEqual([]);
  });

  it("道の小窓を開いてから区間を選ぶと道の小窓は閉じ、別の候補を選んで区間の選びが外れても戻らない", async () => {
    serveRoadsAt([ELSEWHERE]);
    onBackend("POST", "/api/region/road-inspector", () => Response.json(inspectorResult()));
    const { user } = renderHome();
    jobs.respond([FIRST, SECOND], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(2));
    rightClickMap(ELSEWHERE);
    expect(await screen.findByRole("group", { name: translate("map.roadInspector.header") })).toBeInTheDocument();

    clickSegment(mapOnScreen().sourceFeatures("route-segments")[0], HERE);
    expect(header(translate("route.segment.header"))).toBeInTheDocument();
    expect(header(translate("map.roadInspector.header"))).toBeNull();
    await user.click(candidateCards()[1]);
    expect(header(translate("route.segment.header"))).toBeNull();
    expect(header(translate("map.roadInspector.header"))).toBeNull();
  });

  it("「ルート設定」の条件を出して地点を置く間も、点を押すと置かずに小窓を開き、長押しで近い道を開き、近くに道が無ければ開いていた小窓を残す", async () => {
    serveRoadsAt([ELSEWHERE]);
    onBackend("POST", "/api/region/road-inspector", () => Response.json(inspectorResult()));
    const { user } = renderHome();
    await openOverlayList(user);
    await user.click(screen.getByRole("checkbox", { name: "補給・休憩" }));
    await user.keyboard("{Escape}");

    clickMap(ELSEWHERE, [shop]);
    expect(header(translate("map.popup.pointHeader"))).toBeInTheDocument();
    expect(marksAt(ELSEWHERE)).toEqual([]);

    rightClickMap(ELSEWHERE, [shop]);
    expect(await screen.findByRole("group", { name: translate("map.roadInspector.header") })).toBeInTheDocument();
    rightClickMap(HERE);
    await settle();
    expect(header(translate("map.roadInspector.header"))).toBeInTheDocument();
  });

  it("長押しで道を問う間に地図の押しの外で描き始めると、後から届いた道の小窓を開かない", async () => {
    const held = heldReplies();
    onBackend("POST", "/api/region/roads-at", held.reply);
    const { user } = renderHome();

    rightClickMap(ELSEWHERE);
    await user.click(await screen.findByRole("button", { name: translate("map.band.drawLabel") }));
    const road = {
      properties: { feature_key: "1-0" },
      layers: {},
      shape: [
        [ELSEWHERE.longitude, ELSEWHERE.latitude],
        [ELSEWHERE.longitude + 0.001, ELSEWHERE.latitude],
      ],
      travel_along: true,
      travel_against: true,
    };
    await held.answer(0, Response.json([road]));
    await settle();
    expect(header(translate("map.roadInspector.header"))).toBeNull();
  });

  it("道のタイルより寄せた倍率で押すと、道のタイルがあるいちばん寄ったズームで近くの道を問う", async () => {
    renderHome();
    const asked = onBackend("POST", "/api/region/roads-at", () => Response.json([]));
    const around = {
      west: ELSEWHERE.longitude - 0.001,
      south: ELSEWHERE.latitude - 0.001,
      east: ELSEWHERE.longitude + 0.001,
      north: ELSEWHERE.latitude + 0.001,
    };

    act(() => mapOnScreen().moveTo(around, regionTileConfig.road_tile_max_zoom + 2.7));
    rightClickMap(ELSEWHERE);
    await waitFor(() => expect(asked).toHaveLength(1));

    expect((asked[0].body as { z: number }).z).toBe(regionTileConfig.road_tile_max_zoom);
  });

  it("押した道を問うたコマの印が古いと断られたら、道の小窓は開かず、コマの一覧を読み直す（次に押すと新しい印で問う）", async () => {
    const { user } = renderHome();
    await user.click(screen.getByRole("button", { name: translate("route.panels.close") }));
    await settle();
    const framesRead = onBackend("GET", "/api/region/time-frames", () => Response.json(WIDE_TIME_FRAMES));
    const asked = onBackend("POST", "/api/region/roads-at", () => Response.json({ detail: "古い印" }, { status: 409 }));

    rightClickMap(ELSEWHERE);
    await waitFor(() => expect(framesRead).toHaveLength(1));

    expect(asked.map(({ body }) => (body as { frame?: string }).frame)).toEqual([WIDE_TIME_FRAMES.road_surface[0].key]);
    expect(header(translate("map.roadInspector.header"))).toBeNull();
  });

  it("地図の小窓を開いたまま吹き出しを開くと、地図の小窓を閉じる", async () => {
    const user = await openSegmentPopup();

    await openOverlayList(user);

    expect(header(translate("route.segment.header"))).toBeNull();
    expect(screen.getByRole("checkbox", { name: "補給・休憩" })).toBeInTheDocument();
  });
});
