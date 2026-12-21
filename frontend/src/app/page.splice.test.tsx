/**
 * `app/page.tsx`——トップページのうち、「ルートの候補」で候補の区間を入れ替えて新しいルートを作る編集と地図の受け渡し。
 *
 * 見ること: 編集の間は地図で地点も区間も扱わず全部の候補を重ね、「ルートの候補」の見出しに候補1本への操作を出さず、
 * 作り直すと編集が終わること、入れ替えの帯を押すと帯だけを選び（外れる区間と両端を出し）、左の列を畳んでいる間は帯を選ばず区間も開かないこと、「この道に入れ替える」で入れ替えると
 * 作っている途中のルートを今のルートと同じ描き方で描くこと、作り直しの失敗を窓で知らせること、
 * 組み合わせたルートを選んでいる間は元のルートだけを重ねること。スマホでは候補の板の代わりに上の帯と下の板の専用の画面を出し、
 * 地図の帯と板の中の入れ替えの操作・上の帯の戻す操作・板の中の操作で入れ替えから決めるまでができること。
 *
 * 差し替えたもの: backend の応答（網の層）、位置情報の取得、地図の描画（`maplibre-gl`）。子の部品は本物を描く。
 */
import { screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  DESTINATION,
  ELSEWHERE,
  HERE,
  type User,
  chooseMore,
  clickMap,
  clickSegment,
  generate,
  rightClickMap,
  linesOn,
  marksAt,
  renderHome,
  route,
  routeLinesOnMap,
  placeOnMap,
  selectedSectionOnMap,
  serveHome,
  serveRoadsAt,
  useMobileLayout,
} from "@/testing/homePage";
import { POINT_TILE_SOURCES } from "@/features/map/scene/groups/points";
import { sceneLayerId } from "@/features/map/scene/sceneBuilders";
import { computePathBounds } from "@/lib/routeFit";
import { onBackend } from "@/testing/backendServer";
import { mapOnScreen } from "@/testing/maplibre";
import { inspectorResult } from "@/testing/roadInspector";
import { makeGenerationConditions, routeThrough, type Places } from "@/testing/routeFixtures";
import type { RouteCandidate } from "@/types/route";
import { translate } from "@/i18n/config";

vi.mock("maplibre-gl", () => import("@/testing/maplibre"));

let jobs: ReturnType<typeof serveHome>;

beforeEach(() => {
  jobs = serveHome();
});

describe("区間の入れ替え", () => {
  // 地点（[経度, 緯度]）。元の候補は P0→P1→P2→P3→P4 を進み、もう1本は P1 と P2 の間を Q、P3 と P4 の間を R を通って進む
  // （片方の分かれ道だけを入れ替えると、どちらの候補とも違う道になる）。
  const PLACES: Places = {
    P0: [139.7, 35.6],
    P1: [139.71, 35.6],
    P2: [139.72, 35.6],
    P3: [139.73, 35.6],
    P4: [139.74, 35.6],
    Q: [139.715, 35.61],
    R: [139.735, 35.61],
  };

  function through(id: string, names: string[], overrides: Partial<RouteCandidate> = {}) {
    return route(id, { kind: "destination", ...routeThrough(PLACES, names), ...overrides });
  }

  const BASE = through("base", ["P0", "P1", "P2", "P3", "P4"], { estimated_duration_seconds: 1800 });
  const OTHER = through("other", ["P0", "P1", "Q", "P2", "P3", "R", "P4"], { estimated_duration_seconds: 2400 });
  const DESTINATION_CONDITIONS = makeGenerationConditions({
    latitude: HERE.latitude,
    longitude: HERE.longitude,
    destination: DESTINATION,
  });

  /** 目的地を置いて2本の候補を作る。 */
  async function generateTwo(user: User) {
    await placeOnMap(user, DESTINATION, "destination");
    jobs.respond([BASE, OTHER], DESTINATION_CONDITIONS);
    await generate(user);
  }

  const SWAP = translate("route.splice.swap");

  /** 地点の並びを通る線（地点の間の中点を含む）。 */
  const path = (names: string[]) => routeThrough(PLACES, names).geometry.coordinates;

  /** 先頭の候補で編集を始める。 */
  async function startEditing(user: User) {
    await chooseMore(user, translate("route.candidate.splice"));
    await waitFor(() => expect(mapOnScreen().sourceFeatures("route-splice-bands").length).toBeGreaterThan(0));
  }

  it("編集している間は地図で地点も区間も扱わず、全部の候補を重ね、見出しに候補1本への操作を出さない。作り直すと編集が終わる", async () => {
    const { user } = renderHome();
    await generateTwo(user);
    await startEditing(user);
    expect(screen.queryByRole("button", { name: translate("common.moreMenu") })).toBeNull();
    expect(routeLinesOnMap()).toHaveLength(2);
    expect(routeLinesOnMap()).toEqual(expect.arrayContaining([BASE.geometry.coordinates, OTHER.geometry.coordinates]));
    clickMap(ELSEWHERE);
    expect(marksAt(ELSEWHERE)).toEqual([]);
    expect(marksAt(DESTINATION)).toEqual([expect.objectContaining({ draggable: false })]);

    clickSegment(mapOnScreen().sourceFeatures("route-segments")[0], ELSEWHERE);
    await user.click(screen.getByRole("button", { name: translate("route.splice.cancel") }));
    expect(selectedSectionOnMap()).toEqual([]);

    await chooseMore(user, translate("route.candidate.splice"));
    jobs.respond([BASE, OTHER], DESTINATION_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(mapOnScreen().sourceFeatures("route-splice-bands")).toEqual([]));
  });

  it("編集している間も、点を押すと点の小窓を開き、長押しで近い道を開く", async () => {
    serveRoadsAt([{ at: ELSEWHERE, properties: { feature_key: "1-0" } }]);
    onBackend("POST", "/api/region/road-inspector", () => Response.json(inspectorResult()));
    const { user } = renderHome();
    await user.click(screen.getByRole("button", { name: translate("map.overlay.listName") }));
    await user.click(screen.getByRole("checkbox", { name: "補給・休憩" }));
    await user.keyboard("{Escape}");
    await generateTwo(user);
    await startEditing(user);

    clickMap(ELSEWHERE, [
      { layer: sceneLayerId(POINT_TILE_SOURCES.poi.sourceId, "supply_poi"), properties: { kind: "toilets" } },
    ]);
    expect(screen.getByRole("group", { name: translate("map.popup.pointHeader") })).toBeInTheDocument();
    rightClickMap(ELSEWHERE);
    expect(await screen.findByRole("group", { name: translate("map.roadInspector.header") })).toBeInTheDocument();
  });

  it("入れ替えの帯が区間と道に重なった所を押すと、帯を選ぶだけで入れ替えず、区間も道も開かない。選んだ帯へ外れる区間と両端を移し、選んだ帯と外れる区間へ地図を寄せる", async () => {
    serveRoadsAt([{ at: HERE, properties: { feature_key: "1-0" } }]);
    const { user } = renderHome();
    await generateTwo(user);
    await startEditing(user);
    const bands = mapOnScreen().sourceFeatures("route-splice-bands");
    const viaR = bands.find((band) => JSON.stringify(band.geometry).includes(JSON.stringify(PLACES.R)))!;
    const [segment] = mapOnScreen().sourceFeatures("route-segments");
    // 一番上に描かれた地物から並べる（帯は区間の上に重ねて描く）。
    clickMap(HERE, [
      { layer: "route-splice-bands-spliceBandHit", properties: viaR.properties ?? {}, geometry: viaR.geometry },
      { layer: "route-segments-detailHit", properties: segment.properties ?? {}, geometry: segment.geometry },
    ]);

    await waitFor(() => expect(linesOn("route-splice-replaced")).toEqual([path(["P3", "P4"])]));
    expect(
      mapOnScreen()
        .sourceFeatures("route-splice-ends")
        .map((end) => (end.geometry as GeoJSON.Point).coordinates),
    ).toEqual([PLACES.P3, PLACES.P4]);
    expect(mapOnScreen().fits().at(-1)?.bounds).toEqual(
      computePathBounds([(viaR.geometry as GeoJSON.LineString).coordinates, path(["P3", "P4"])]),
    );
    expect(screen.getByRole("button", { name: translate("route.splice.undo") })).toBeDisabled();
    expect(screen.queryByRole("group", { name: translate("map.roadInspector.header") })).toBeNull();
    await user.click(screen.getByRole("button", { name: translate("route.splice.cancel") }));
    expect(selectedSectionOnMap()).toEqual([]);
  });

  it("左の列を畳んでいる間は、入れ替えの帯を押しても選ばず、区間を押しても開かない", async () => {
    const { user } = renderHome();
    await generateTwo(user);
    await startEditing(user);
    const viaR = mapOnScreen()
      .sourceFeatures("route-splice-bands")
      .find((band) => JSON.stringify(band.geometry).includes(JSON.stringify(PLACES.R)))!;
    const clickViaR = () =>
      clickMap(HERE, [
        { layer: "route-splice-bands-spliceBandHit", properties: viaR.properties ?? {}, geometry: viaR.geometry },
      ]);
    const [segment] = mapOnScreen().sourceFeatures("route-segments");
    const replaced = linesOn("route-splice-replaced");
    expect(replaced).not.toEqual([path(["P3", "P4"])]);

    await user.click(screen.getByRole("button", { name: translate("route.panels.close") }));
    clickViaR();
    clickSegment(segment, ELSEWHERE);
    expect(screen.queryByRole("group", { name: translate("route.segment.header") })).toBeNull();
    await user.click(screen.getByRole("button", { name: translate("route.panels.open") }));
    expect(linesOn("route-splice-replaced")).toEqual(replaced);
    clickViaR();
    await waitFor(() => expect(linesOn("route-splice-replaced")).toEqual([path(["P3", "P4"])]));
  });

  it("「この道に入れ替える」で選んだ帯へ入れ替え、作っている途中のルートを今のルートの区間として描き、外れた元の道は描かない", async () => {
    const { user } = renderHome();
    await generateTwo(user);
    await startEditing(user);
    const viaR = mapOnScreen()
      .sourceFeatures("route-splice-bands")
      .find((band) => JSON.stringify(band.geometry).includes(JSON.stringify(PLACES.R)))!;
    clickMap(HERE, [
      { layer: "route-splice-bands-spliceBandHit", properties: viaR.properties ?? {}, geometry: viaR.geometry },
    ]);
    await user.click(await screen.findByRole("button", { name: SWAP }));

    await waitFor(() => expect(screen.getByRole("button", { name: translate("route.splice.undo") })).toBeEnabled());
    const segments = linesOn("route-segments");
    expect(segments).toEqual(expect.arrayContaining([path(["P3", "R"]), path(["R", "P4"]), path(["P0", "P1"])]));
    expect(segments).not.toContainEqual(path(["P3", "P4"]));
    // 残った入れ替え先（Q）を選び直し、その外れる区間を出す。
    expect(linesOn("route-splice-replaced")).toEqual([path(["P1", "P2"])]);
  });

  it("作り直しの失敗は前の候補を残して窓で知らせ、作った組み合わせたルートを選んでいる間は、地図に元のルートだけを重ねる", async () => {
    const { user } = renderHome();
    await generateTwo(user);
    jobs.fail("混雑しています");
    await generate(user);
    const notice = await screen.findByRole("dialog", { name: translate("route.generation.noticeTitle.remade") });
    expect(notice).toHaveAccessibleDescription("混雑しています");
    await user.click(within(notice).getByRole("button", { name: translate("common.close") }));
    expect(routeLinesOnMap()).toHaveLength(2);
    await startEditing(user);
    const [band] = mapOnScreen().sourceFeatures("route-splice-bands");
    clickMap(HERE, [
      { layer: "route-splice-bands-spliceBandHit", properties: band.properties ?? {}, geometry: band.geometry },
    ]);
    await user.click(await screen.findByRole("button", { name: SWAP }));
    jobs.respond(
      [route("evaluated", { edge_ids: ["P0-P1", "P1-Q", "Q-P2", "P2-P3", "P3-P4"] })],
      DESTINATION_CONDITIONS,
    );
    await user.click(await screen.findByRole("button", { name: translate("route.splice.apply") }));

    await waitFor(() => expect(routeLinesOnMap()).toHaveLength(2));
    const [created] = linesOn("route-selected");
    expect(routeLinesOnMap()).toEqual(expect.arrayContaining([BASE.geometry.coordinates, created]));
    expect(created).not.toEqual(BASE.geometry.coordinates);
    expect(created).not.toEqual(OTHER.geometry.coordinates);
  });
});

describe("スマホの区間の入れ替えの画面", () => {
  const PLACES: Places = { P0: [139.7, 35.6], P1: [139.71, 35.6], Q: [139.705, 35.61], P2: [139.72, 35.6] };
  const BASE = route("base", { kind: "destination", ...routeThrough(PLACES, ["P0", "P1", "P2"]) });
  const OTHER = route("other", { kind: "destination", ...routeThrough(PLACES, ["P0", "Q", "P1", "P2"]) });
  const CONDITIONS = makeGenerationConditions({
    latitude: HERE.latitude,
    longitude: HERE.longitude,
    destination: DESTINATION,
  });
  const [CANCEL, UNDO, RESET, PREVIEW, APPLY] = (["cancel", "undo", "reset", "preview", "apply"] as const).map((id) =>
    translate(`route.splice.${id}`),
  );
  const screenSheet = () => screen.getByRole("region", { name: translate("route.splice.heading") });
  const outcomeBoard = () => screen.queryByRole("region", { name: translate("route.outcome.list") });

  /** 地図で帯を押して選び、板の「この道に入れ替える」で入れ替える。 */
  async function swapBand(user: User) {
    const [band] = mapOnScreen().sourceFeatures("route-splice-bands");
    clickMap(HERE, [
      { layer: "route-splice-bands-spliceBandHit", properties: band.properties ?? {}, geometry: band.geometry },
    ]);
    await user.click(await within(screenSheet()).findByRole("button", { name: translate("route.splice.swap") }));
  }

  async function open(user: User) {
    await chooseMore(user, translate("route.candidate.splice"), outcomeBoard()!);
    await waitFor(() => expect(mapOnScreen().sourceFeatures("route-splice-bands").length).toBeGreaterThan(0));
  }

  it("候補の板の代わりに上の帯と下の板を出し、やめると候補へ戻る。上の帯で戻し、板の中で評価・引き上げ・決めるができる", async () => {
    useMobileLayout();
    const { user } = renderHome();
    await placeOnMap(user, DESTINATION, "destination");
    jobs.respond([BASE, OTHER], CONDITIONS);
    await generate(user);
    await open(user);

    expect(outcomeBoard()).toBeNull();
    // 題は上の帯の見出しと、下の板の読み上げの名前の2つに付く。
    const topBar = () =>
      screen
        .getAllByRole("heading", { name: translate("route.splice.heading") })
        .find((heading) => !screenSheet().contains(heading))!
        .closest("header")!;
    await user.click(within(topBar()).getByRole("button", { name: CANCEL }));
    expect(outcomeBoard()).not.toBeNull();
    expect(screen.queryByRole("region", { name: translate("route.splice.heading") })).toBeNull();

    await open(user);
    const sheet = () => within(screenSheet());
    const bar = () => within(topBar());
    // 戻す2つは上の帯、評価と決定は下の板の閉じた段にある。
    expect(screenSheet().getAttribute("data-level")).toBe("closed");
    await swapBand(user);
    await waitFor(() => expect(bar().getByRole("button", { name: UNDO })).toBeEnabled());
    await user.click(bar().getByRole("button", { name: UNDO }));
    expect(bar().getByRole("button", { name: UNDO })).toBeDisabled();
    await swapBand(user);
    await waitFor(() => expect(bar().getByRole("button", { name: RESET })).toBeEnabled());
    await user.click(bar().getByRole("button", { name: RESET }));
    expect(bar().getByRole("button", { name: RESET })).toBeDisabled();
    await swapBand(user);

    // どの候補とも違う道を評価の答えにする（同じ道なら決める代わりに切り替えを出す）。
    jobs.respond([route("evaluated", { edge_ids: ["P0-Q", "Q-P1"] })], CONDITIONS);
    const submitted = jobs.submitted.length;
    await user.click(await sheet().findByRole("button", { name: PREVIEW }));
    await waitFor(() =>
      expect(sheet().getByRole("button", { name: PREVIEW })).not.toHaveAttribute("aria-busy", "true"),
    );
    expect(jobs.submitted).toHaveLength(submitted + 1);
    // 閉じた段の結果の1行が、入れ替えたあとの時間と距離に替わる。
    expect(screenSheet().querySelector("p[data-state=evaluated]")).not.toBeNull();
    await user.click(sheet().getByRole("button", { name: translate("common.bottomSheet.handle") }));
    expect(screenSheet().getAttribute("data-level")).toBe("open");
    expect(sheet().getByText(translate("route.figures.distance"), { selector: "dt" })).toBeInTheDocument();

    await user.click(sheet().getByRole("button", { name: APPLY }));
    await waitFor(() => expect(outcomeBoard()).not.toBeNull());
    expect(jobs.submitted).toHaveLength(submitted + 1);
    expect(screen.queryByRole("heading", { name: translate("route.splice.heading") })).toBeNull();
  });
});
