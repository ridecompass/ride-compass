/**
 * `app/page.tsx`——トップページのうち、「ルートの候補」で候補の区間を入れ替えて新しいルートを作る編集と地図の受け渡し。
 *
 * 見ること: 編集の間は地図で地点も区間も扱わず全部の候補を重ね、「ルートの候補」の見出しに候補1本への操作を出さず、
 * 作り直すと編集が終わること、入れ替えの帯を押すと帯だけを選ぶこと、作り直しの失敗を窓で知らせること、
 * 組み合わせたルートを選んでいる間は元のルートだけを重ねること。スマホでは候補の板の代わりに上の帯と下の板の専用の画面を出し、
 * 地図の帯と上の帯の戻す操作・板の中の操作で入れ替えから決めるまでができること。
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
  linesOn,
  marksAt,
  renderHome,
  route,
  routeLinesOnMap,
  selectDestination,
  selectedSectionOnMap,
  serveHome,
  serveRoadsAt,
  useMobileLayout,
} from "@/testing/homePage";
import { mapOnScreen } from "@/testing/maplibre";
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
    await selectDestination(user);
    clickMap(DESTINATION);
    jobs.respond([BASE, OTHER], DESTINATION_CONDITIONS);
    await generate(user);
  }

  /** 先頭の候補で編集を始める。 */
  async function startEditing(user: User) {
    await chooseMore(user, translate("route.candidate.splice"));
    await waitFor(() => expect(mapOnScreen().sourceFeatures("route-splice-bands").length).toBeGreaterThan(0));
  }

  it("編集している間は地図で地点も区間も扱わず、全部の候補を重ね、見出しに候補1本への操作を出さない。作り直すと編集が終わる", async () => {
    const { user } = renderHome();
    await generateTwo(user);
    await startEditing(user);
    await user.click(screen.getByRole("button", { name: translate("common.moreMenu") }));
    expect(screen.queryByRole("button", { name: translate("route.candidate.gpx") })).toBeNull();
    await user.keyboard("{Escape}");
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

  it("入れ替えの帯が区間と道に重なった所を押すと、帯の入れ替えだけを選び、区間も道も開かない", async () => {
    serveRoadsAt([{ at: HERE, properties: { feature_key: "1-0" } }]);
    const { user } = renderHome();
    await generateTwo(user);
    await startEditing(user);
    const [band] = mapOnScreen().sourceFeatures("route-splice-bands");
    const [segment] = mapOnScreen().sourceFeatures("route-segments");
    // 一番上に描かれた地物から並べる（帯は区間の上に重ねて描く）。
    clickMap(HERE, [
      { layer: "route-splice-bands-spliceBandHit", properties: band.properties ?? {}, geometry: band.geometry },
      { layer: "route-segments-detailHit", properties: segment.properties ?? {}, geometry: segment.geometry },
    ]);

    expect(await screen.findByRole("button", { name: translate("route.splice.undo") })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: translate("map.roadInspector.header") })).toBeNull();
    await user.click(screen.getByRole("button", { name: translate("route.splice.cancel") }));
    expect(selectedSectionOnMap()).toEqual([]);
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

  function pressBand() {
    const [band] = mapOnScreen().sourceFeatures("route-splice-bands");
    clickMap(HERE, [
      { layer: "route-splice-bands-spliceBandHit", properties: band.properties ?? {}, geometry: band.geometry },
    ]);
  }

  async function open(user: User) {
    await chooseMore(user, translate("route.candidate.splice"), outcomeBoard()!);
    await waitFor(() => expect(mapOnScreen().sourceFeatures("route-splice-bands").length).toBeGreaterThan(0));
  }

  it("候補の板の代わりに上の帯と下の板を出し、やめると候補へ戻る。上の帯で戻し、板の中で評価・引き上げ・決めるができる", async () => {
    useMobileLayout();
    const { user } = renderHome();
    await selectDestination(user);
    clickMap(DESTINATION);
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
    // 戻す2つは上の帯、評価と決定は下の板の小の段にある。
    expect(screenSheet().getAttribute("data-level")).toBe("small");
    for (const name of [UNDO, RESET]) expect(bar().getByRole("button", { name })).toBeDisabled();
    for (const name of [PREVIEW, APPLY]) expect(sheet().getByRole("button", { name })).toBeDisabled();
    pressBand();
    await waitFor(() => expect(bar().getByRole("button", { name: UNDO })).toBeEnabled());
    await user.click(bar().getByRole("button", { name: UNDO }));
    expect(bar().getByRole("button", { name: UNDO })).toBeDisabled();
    pressBand();
    await waitFor(() => expect(bar().getByRole("button", { name: RESET })).toBeEnabled());
    await user.click(bar().getByRole("button", { name: RESET }));
    expect(bar().getByRole("button", { name: RESET })).toBeDisabled();
    pressBand();

    // どの候補とも違う道を評価の答えにする（同じ道なら決める代わりに切り替えを出す）。
    jobs.respond([route("evaluated", { edge_ids: ["P0-Q", "Q-P1"] })], CONDITIONS);
    const submitted = jobs.submitted.length;
    await user.click(await sheet().findByRole("button", { name: PREVIEW }));
    await waitFor(() =>
      expect(sheet().getByRole("button", { name: PREVIEW })).not.toHaveAttribute("aria-busy", "true"),
    );
    expect(jobs.submitted).toHaveLength(submitted + 1);
    // 小の段の結果の1行が、入れ替えたあとの時間と距離に替わる。
    expect(screenSheet().querySelector("p[data-state=evaluated]")).not.toBeNull();
    await user.click(sheet().getByRole("button", { name: translate("common.bottomSheet.handle") }));
    expect(screenSheet().getAttribute("data-level")).toBe("medium");
    expect(sheet().getByText(translate("route.figures.distance"), { selector: "dt" })).toBeInTheDocument();

    await user.click(sheet().getByRole("button", { name: APPLY }));
    await waitFor(() => expect(outcomeBoard()).not.toBeNull());
    expect(jobs.submitted).toHaveLength(submitted + 1);
    expect(screen.queryByRole("heading", { name: translate("route.splice.heading") })).toBeNull();
  });
});
