/**
 * `app/page.tsx`——トップページのうち、地図を押したときに起きること。
 *
 * 見ること: 地図を押すと、効いているパネルによらず押した物の小窓を開き（何も無い所・ピンは地点の小窓）、地点を置くのは小窓の
 * ボタンだけであることと、地図の選択・収め方がパネルの選択に従うこと。地図を動かすのは
 * 見せたいもの（ルート・地点）が見えている所の外のときだけで、倍率を寄せないこと（例外は、生成した・候補のカードを押したときに
 * ルートを見えている所いっぱいに収めること）。選んでいる候補の名前の札（カードと同じ名前）。
 * 今の拡大率で描かない情報の拡大の印を押すと確認を出し、「拡大」を選んだときだけ、中心を動かさずにその情報を描ける拡大率へ寄せること。
 *
 * ここで見ないもの: 地図に置く地点（ピン・名前のある点・目的地・保存済みの地点）は`app/page.places.test.tsx`が、小窓がいつも1つで
 * 最後に押した物の中身を出すことと道の小窓は`app/page.popups.test.tsx`が、ルートの近くの点の描き方と点の小窓は
 * `app/page.routePoints.test.tsx`が見る。
 *
 * 差し替えたもの: backend の応答（網の層）、位置情報の取得、地図の描画（`maplibre-gl`）。子の部品は本物を描く。
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { POINT_TILE_SOURCES } from "@/features/map/scene/groups/points";
import { sceneLayerId } from "@/features/map/scene/sceneBuilders";
import {
  DESTINATION,
  ELSEWHERE,
  FAR_VIEW,
  FIRST,
  HERE,
  LOOP_CONDITIONS,
  SECOND,
  candidateCards,
  clickMap,
  clickSegment,
  generate,
  linesOn,
  marksAt,
  renderHome,
  route,
  backToConditions,
  openDetails,
  placeOnMap,
  selectedSectionOnMap,
  spotButton,
  serveHome,
  pointRowName,
} from "@/testing/homePage";
import { mapOnScreen, type PointedFeature } from "@/testing/maplibre";
import { pointTitle } from "@/features/route/pointNames";
import { installGeolocation } from "@/testing/geolocation";
import { StandInMap } from "@/testing/maplibreStandIn/map";
import { makeGenerationConditions, makeRouteSegment } from "@/testing/routeFixtures";
import { translate } from "@/i18n/config";
import { answerZoomConfirm, ZOOM_TO_SHOW } from "@/testing/zoomToShow";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";

/** 地点の呼び名。 */
const ORIGIN_NAME = translate("common.pin.origin");

vi.mock("maplibre-gl", () => import("@/testing/maplibre"));

let jobs: ReturnType<typeof serveHome>;

beforeEach(() => {
  jobs = serveHome();
});

/** PC の左の列の区分の題。効いている区分の題は、地図の操作がそこへ効くことを添える。 */
const heading = (which: "settings" | "outcome") =>
  screen.getByRole("heading", {
    name: translate(which === "settings" ? "route.settingsTabs.label" : "route.outcome.list"),
  });

describe("地図で扱えること", () => {
  it("何も無い所を押すと、効いているパネルによらずピンを立てずに地点の小窓を開き、小窓のボタンで置くと「ルート設定」の条件にその行を出し、経由地が生成の受け付ける数に達すると「経由」を押せない", async () => {
    const { user } = renderHome();
    await openDetails(user);

    clickMap(ELSEWHERE);
    expect(marksAt(ELSEWHERE)).toEqual([]);
    await user.click(spotButton("waypoint"));

    expect(marksAt(ELSEWHERE)).toEqual([expect.objectContaining({ draggable: true })]);
    expect(
      screen.getByRole("button", {
        name: translate("route.pointList.remove", { title: translate("common.pin.waypoint", { label: "1" }) }),
      }),
    ).toBeInTheDocument();

    for (let index = 1; index < routeGenerateConfig.max_waypoints; index++) {
      await placeOnMap(user, { ...ELSEWHERE, latitude: ELSEWHERE.latitude + index * 0.001 }, "waypoint");
    }
    clickMap(ELSEWHERE);
    expect(spotButton("waypoint")).toBeDisabled();
    expect(spotButton("destination")).toBeEnabled();
  });

  it("地点のピンは「ルート設定」を出している間だけ（列を畳んでも）出してつかめ、候補を見ている間は出さない", async () => {
    const { user } = renderHome();
    await placeOnMap(user, DESTINATION, "destination");
    const pin = () => marksAt(DESTINATION)[0];
    await user.click(screen.getByRole("button", { name: translate("route.panels.close") }));
    expect(pin()).toMatchObject({
      draggable: true,
      element: expect.objectContaining({ style: expect.objectContaining({ visibility: "visible" }) }),
    });

    await user.click(screen.getByRole("button", { name: translate("route.panels.open") }));
    jobs.respond([FIRST], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(heading("outcome")).toHaveAccessibleDescription(translate("common.operatingOnMap")));
    expect(pin()).toMatchObject({
      draggable: false,
      element: expect.objectContaining({ style: expect.objectContaining({ visibility: "hidden" }) }),
    });
  });

  it("PC の左の列は最後に触った区分が効いてその題に添える", async () => {
    const { user } = renderHome();
    expect(heading("outcome")).not.toHaveAccessibleDescription();

    jobs.respond([FIRST, SECOND], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(2));
    expect(heading("settings")).not.toHaveAccessibleDescription();
    expect(heading("outcome")).toHaveAccessibleDescription(translate("common.operatingOnMap"));

    await user.click(screen.getByRole("button", { name: pointRowName(ORIGIN_NAME, translate("common.here")) }));
    await user.keyboard("{Escape}");
    expect(heading("settings")).toHaveAccessibleDescription(translate("common.operatingOnMap"));
    expect(heading("outcome")).not.toHaveAccessibleDescription();
  });

  it("PC でも、作り直しが0件なら「ルート設定」が効いたままにする", async () => {
    const { user } = renderHome();
    jobs.respond([FIRST], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));

    jobs.respond([], LOOP_CONDITIONS, "起点の近くに道路データがありません");
    await generate(user);
    const notice = await screen.findByRole("dialog", { name: translate("route.generation.noticeTitle.remade") });
    await user.click(within(notice).getByRole("button", { name: translate("common.close") }));
    expect(heading("settings")).toHaveAccessibleDescription(translate("common.operatingOnMap"));
  });

  it("区間を押すと、どのパネルが効いている間も閉じている間も地図の小窓に中身を出す", async () => {
    const { user } = renderHome();
    jobs.respond([FIRST], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    const [drawnSegment] = mapOnScreen().sourceFeatures("route-segments");

    clickSegment(drawnSegment, HERE);
    expect(screen.getByRole("group", { name: translate("route.segment.header") })).toBeInTheDocument();
    clickMap(ELSEWHERE);

    await user.click(screen.getByRole("button", { name: pointRowName(ORIGIN_NAME, translate("common.here")) }));
    await user.keyboard("{Escape}");
    clickSegment(drawnSegment, HERE);
    expect(screen.getByRole("group", { name: translate("route.segment.header") })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: translate("route.panels.close") }));
    clickSegment(drawnSegment, HERE);
    expect(screen.getByRole("group", { name: translate("route.segment.header") })).toBeInTheDocument();
  });

  it("区間を選んでいる間は、地図にその区間の範囲の縁取りを出し、外すと消す。地図で区間を押すと、縁取りは候補の区間の道なりの形になる（地図の区間の線は形の外の中身を持たない）", async () => {
    // 道なりの形が、始点と終点を結ぶ直線と違う区間。
    const curved = makeRouteSegment({
      start_latitude: 35.7,
      start_longitude: 139.7,
      end_latitude: 35.7,
      end_longitude: 139.71,
      distance_km: 1,
      geometry: {
        type: "LineString",
        coordinates: [
          [139.7, 35.7],
          [139.705, 35.702],
          [139.71, 35.7],
        ],
      },
      point_distances_m: [0, 500, 1000],
    });
    const { user } = renderHome();
    jobs.respond([route("curved", { segments: [curved], geometry: curved.geometry! })], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    expect(selectedSectionOnMap()).toEqual([]);

    const [drawnSegment] = mapOnScreen().sourceFeatures("route-segments");
    clickSegment(drawnSegment, HERE);
    expect(selectedSectionOnMap()).toEqual([curved.geometry!.coordinates]);

    clickMap(ELSEWHERE);
    expect(selectedSectionOnMap()).toEqual([]);
  });

  it("効いているパネルが別のパネルへ移ると、前のパネルで地図に出した選択（選んだ区間・小窓）を外し、閉じるだけなら外さない", async () => {
    const { user } = renderHome();
    await user.click(screen.getByRole("button", { name: translate("map.overlay.listName") }));
    await user.click(screen.getByRole("checkbox", { name: "補給・休憩" }));
    await user.keyboard("{Escape}");
    const shop: PointedFeature = {
      layer: sceneLayerId(POINT_TILE_SOURCES.poi.sourceId, "supply_poi"),
      properties: { name: "角の店", kind: "convenience" },
      geometry: { type: "Point", coordinates: [DESTINATION.longitude, DESTINATION.latitude] },
    };
    await placeOnMap(user, DESTINATION, "destination");
    jobs.respond(
      [FIRST],
      makeGenerationConditions({ latitude: HERE.latitude, longitude: HERE.longitude, destination: DESTINATION }),
    );
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    const [drawnSegment] = mapOnScreen().sourceFeatures("route-segments");

    // 「ルートの候補」で選んだ区間は、詳細設定へ移ると小窓に出ず、戻っても選ばれていない。
    clickSegment(drawnSegment, HERE);
    await openDetails(user);
    expect(screen.queryByRole("group", { name: translate("route.segment.header") })).toBeNull();
    await user.click(candidateCards()[0]);
    expect(selectedSectionOnMap()).toEqual([]);

    // 詳細設定を開いた間に開いた点の小窓は、「ルートの候補」へ移ると消える。
    await openDetails(user);
    clickMap(DESTINATION, [shop]);
    expect(await screen.findByRole("button", { name: "角の店" })).toBeInTheDocument();
    await user.click(candidateCards()[0]);
    expect(screen.queryByRole("button", { name: "角の店" })).toBeNull();

    // 閉じるだけなら、「ルートの候補」で選んだ区間を地図の小窓で読める。
    clickSegment(drawnSegment, HERE);
    await user.click(screen.getByRole("button", { name: translate("route.panels.close") }));
    expect(screen.getByRole("group", { name: translate("route.segment.header") })).toBeInTheDocument();
  });
});

describe("ルートを収める", () => {
  it("生成すると選んでいる先頭の1本を、候補のカード（今選んでいるカードも）を押すとその1本を、今より寄ることも含めて見えている所いっぱいに収め、地図の候補の線を押して選んだときは収め直さない。収めるのは、候補を出した画面を描いてから（板や窓が覆う所を、描いたあとの大きさで避ける）", async () => {
    const { user } = renderHome();
    // 収めた時点で、候補の一覧が描かれていたか。
    const listedAtFit: boolean[] = [];
    const fitBounds = StandInMap.prototype.fitBounds;
    const spy = vi.spyOn(StandInMap.prototype, "fitBounds").mockImplementation(function (this: StandInMap, ...args) {
      listedAtFit.push(screen.queryByRole("list", { name: translate("route.outcome.list") }) !== null);
      return fitBounds.apply(this, args);
    });
    onTestFinished(() => spy.mockRestore());
    act(() => mapOnScreen().moveTo(FAR_VIEW, 12));
    jobs.respond([FIRST, SECOND], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(2));
    // 先頭の1本は東へ、2本目は北へ伸びるので、全部の候補を収めると両方を含む四角になる。
    await waitFor(() =>
      expect(mapOnScreen().fits().at(-1)).toEqual({
        bounds: [
          [139.7, 35.7],
          [139.71, 35.7],
        ],
      }),
    );
    expect(listedAtFit).toEqual([true]);

    await user.click(candidateCards()[1]);
    expect(mapOnScreen().fits().at(-1)).toEqual({
      bounds: [
        [139.7, 35.7],
        [139.7, 35.71],
      ],
    });

    await user.click(candidateCards()[0]);
    // 今選んでいるカードを押しても、そのルートの全体へ収め直す。
    const beforeSameCard = mapOnScreen().fits().length;
    await user.click(candidateCards()[0]);
    expect(mapOnScreen().fits()).toHaveLength(beforeSameCard + 1);
    const fitted = mapOnScreen().fits().length;
    const [secondLine] = mapOnScreen()
      .sourceFeatures("route-candidates")
      .filter((line) => line.properties?.routeId === SECOND.id);
    clickMap(ELSEWHERE, [
      {
        layer: "route-candidates-candidateHit",
        properties: secondLine.properties ?? {},
        geometry: secondLine.geometry,
      },
    ]);
    expect(linesOn("route-selected")).toEqual([SECOND.geometry.coordinates]);
    expect(mapOnScreen().fits()).toHaveLength(fitted);
  });
});

describe("地点を見せる", () => {
  it("「現在地に移動」は、現在地が見えている所の中にあっても倍率を変えずに真ん中へ動かし、地図で置いた地点は見えていれば動かさない。「出発地を現在地に戻す」は、見えている所の外の現在地へ寄せる", async () => {
    installGeolocation(HERE);
    const { user } = renderHome();

    act(() => mapOnScreen().moveTo({ west: 139.69, south: 35.64, east: 139.73, north: 35.71 }, 12));
    await user.click(screen.getByRole("button", { name: translate("map.locate.label") }));
    expect(mapOnScreen().eases()).toEqual([{ center: [HERE.longitude, HERE.latitude] }]);
    expect(mapOnScreen().zoom()).toBe(12);

    await placeOnMap(user, ELSEWHERE, "origin");
    expect(marksAt(ELSEWHERE)).toHaveLength(1);
    expect(mapOnScreen().eases()).toHaveLength(1);

    act(() => mapOnScreen().moveTo({ west: 140.0, south: 36.0, east: 140.1, north: 36.1 }, 12));
    await user.click(screen.getByRole("button", { name: translate("route.pointList.resetOrigin") }));
    await waitFor(() => expect(mapOnScreen().eases()).toHaveLength(2));
    expect(mapOnScreen().eases()[1]).toEqual({ center: [HERE.longitude, HERE.latitude] });
  });

  it("地点の一覧で経由地を先頭へ動かして出発地にすると、見えている所の外にあればそこへ寄せる", async () => {
    installGeolocation(HERE);
    const { user } = renderHome();
    await placeOnMap(user, ELSEWHERE, "waypoint");
    act(() => mapOnScreen().moveTo({ west: 140.0, south: 36.0, east: 140.1, north: 36.1 }, 12));
    const eased = mapOnScreen().eases().length;

    // 行の高さはテスト環境に無いレイアウトの実寸なので、テストが決める（高さ32・間0で、上から32ずつ）。
    const rows = [...document.querySelectorAll<HTMLElement>("[data-point-row]")];
    rows.forEach((row, index) =>
      vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, index * 32, 300, 32)),
    );
    const handle = screen.getByRole("button", {
      name: translate("route.pointList.move", { title: pointTitle({ role: "waypoint", index: 0 }) }),
    });
    fireEvent.pointerDown(handle, { pointerId: 1, isPrimary: true, clientY: 48 });
    fireEvent.pointerMove(handle, { pointerId: 1, isPrimary: true, clientY: 0 });
    fireEvent.pointerUp(handle, { pointerId: 1, isPrimary: true, clientY: 0 });

    await waitFor(() => expect(mapOnScreen().eases()).toHaveLength(eased + 1));
    expect(mapOnScreen().eases().at(-1)).toEqual({ center: [ELSEWHERE.longitude, ELSEWHERE.latitude] });
  });
});

describe("拡大の印", () => {
  it("今の拡大率で描かない情報の行の拡大の印を押すと、その情報を表示できる拡大率まで拡大するかを確かめ、キャンセルなら地図を動かさず、拡大なら中心を動かさずにその拡大率へ寄せ、寄せた拡大率では行がチェックに戻る", async () => {
    const bounds = { west: 139.69, south: 35.64, east: 139.73, north: 35.71 };
    const { user } = renderHome();
    act(() => mapOnScreen().moveTo(bounds, 1));
    await user.click(screen.getByRole("button", { name: translate("map.overlay.listName") }));
    const [button] = screen.getAllByRole("button", { name: ZOOM_TO_SHOW });
    const layer = button.getAttribute("aria-description")!;

    await user.click(button);
    await answerZoomConfirm(user, layer, false);
    expect(mapOnScreen().eases()).toEqual([]);

    await user.click(button);
    await answerZoomConfirm(user, layer, true);
    const [eased] = mapOnScreen().eases();
    expect(eased).toEqual({ zoom: expect.any(Number) });
    expect(eased.zoom).toBeGreaterThan(1);

    act(() => mapOnScreen().moveTo(bounds, eased.zoom!));
    expect(screen.getByRole("checkbox", { name: layer })).toBeInTheDocument();
  });
});

describe("候補の名前の札", () => {
  it("選んでいる候補のルートの上に、カードと同じ名前の札を出し、走り始めたら出さない", async () => {
    const { user } = renderHome();
    jobs.respond([FIRST, SECOND], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(2));
    const name = translate("route.tabLabel.generated", { number: "1" });
    const tags = () =>
      mapOnScreen()
        .markers()
        .filter((mark) => mark.element.textContent === name);
    expect(candidateCards()[0]).toHaveTextContent(name);
    await waitFor(() => expect(tags()).toHaveLength(1));

    await user.click(screen.getByRole("button", { name: translate("route.candidate.ride") }));
    expect(tags()).toEqual([]);
  });
});
