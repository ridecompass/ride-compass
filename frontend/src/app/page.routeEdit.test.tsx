/**
 * `app/page.tsx`——トップページのうち、選んだ候補を直す「ルート編集」と地図の受け渡し。
 *
 * 見ること: 「編集」で始めると候補への操作の代わりに編集の面を出し、地図はルートだけにすること。ルートを2か所押して
 * 始点・終点を置き、間を描くと候補が並び、カードと地図の線・名前の札のどれを押しても選べること。変更すると変更した所が一覧と地図に並び、難所と合わせて押した所を地図で囲み、
 * 1つずつ取り消せ、確定すると編集で作ったルートを元のルートと重ねて出すこと。スマホでは上の帯と下の板の専用の画面を出し、変更を残して
 * 戻るときだけ確かめること。作ったときの条件が無い候補（読み込み直して走行に戻った）では、理由を出して「編集」を押せないこと。
 *
 * ここで見ないもの: 要求の中身・取り消しの積み方・待ちと失敗 → `features/route/useRouteEdit.test.ts`。
 * グラフの重ね方 → `features/route/routeOverlay.test.ts`。
 *
 * 差し替えたもの: backend の応答（網の層）、位置情報の取得、地図の描画（`maplibre-gl`）、地図をなぞる部品（`terra-draw`）。子の部品は本物を描く。
 */
import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { saveRideProgress, saveRideRoute } from "@/features/ride/rideSession";
import { candidateName } from "@/features/route/routeTabLabel";
import { translate } from "@/i18n/config";
import { onBackend } from "@/testing/backendServer";
import {
  ELSEWHERE,
  bandTagFocusable,
  LOOP_CONDITIONS,
  RIDDEN,
  type User,
  candidateCards,
  clickMap,
  clickSegment,
  generate,
  linesOn,
  marksAt,
  renderHome,
  route,
  routeLinesOnMap,
  selectedSectionOnMap,
  serveHome,
  showRoadSurface,
  useMobileLayout,
} from "@/testing/homePage";
import { mapOnScreen } from "@/testing/maplibre";
import { makeGenerationConditions, routeThrough, type Places } from "@/testing/routeFixtures";
import type { RouteCandidate, RouteGenerateRequest } from "@/types/route";

vi.mock("maplibre-gl", () => import("@/testing/maplibre"));

/** 地図をなぞる部品の代役が受けた、描き終えたときの手続きと、そのとき返す線。 */
const drawing = vi.hoisted(() => ({ finish: null as ((id: string) => void) | null, line: null as unknown }));

vi.mock("terra-draw", () => ({
  TerraDraw: class {
    on(event: string, listener: (id: string) => void) {
      if (event === "finish") drawing.finish = listener;
    }
    start() {}
    stop() {
      drawing.finish = null;
    }
    setMode() {}
    getSnapshotFeature() {
      return drawing.line;
    }
    removeFeatures() {}
  },
  TerraDrawFreehandLineStringMode: class {},
}));
vi.mock("terra-draw-maplibre-gl-adapter", () => ({ TerraDrawMapLibreGLAdapter: class {} }));

// 東西に並ぶ道（A〜D）で出て、南の道（E・F）で戻る周回。B〜C の北に、別の道の地点（P〜S）がある。
const PLACES: Places = {
  A: [139.7, 35.6],
  B: [139.71, 35.6],
  C: [139.72, 35.6],
  D: [139.73, 35.6],
  E: [139.73, 35.58],
  F: [139.7, 35.58],
  P: [139.71, 35.604],
  Q: [139.72, 35.604],
  R: [139.71, 35.605],
  S: [139.72, 35.605],
};
/** 地点の並びを通る線（地点の間の中点を含む）。 */
const path = (names: string) => routeThrough(PLACES, [...names]).geometry.coordinates;

/** 地点を順に通るルート。 */
function through(names: string, id = "api", overrides: Partial<RouteCandidate> = {}): RouteCandidate {
  const shape = routeThrough(PLACES, [...names]);
  const distance_km = shape.segments.reduce((km, segment) => km + segment.distance_km, 0);
  return route(id, {
    ...shape,
    geometry: { type: "LineString", coordinates: shape.geometry.coordinates.map((at) => [...at, 5]) },
    distance_km,
    estimated_duration_seconds: distance_km * 240,
    ...overrides,
  });
}
const SPOT_NAME = "砂利";
/** 編集の答えの1本。`before`と`after`は変えた所の両端の地点、`hard`は難所の両端の地点（どれもルートの中の並びの番号）。 */
function edited(names: string, before: [number, number], after: [number, number], hard?: [number, number]) {
  const made = through(names);
  const kmOf = (candidate: RouteCandidate, ends: [number, number]) =>
    ends.map((i) => candidate.point_distances_m[i * 2] / 1000) as [number, number];
  const spans = before[0] < before[1] ? [{ same: false, before: kmOf(BASE, before), after: kmOf(made, after) }] : [];
  const figures = { distance_km: 1, estimated_duration_seconds: 240, burden_seconds: 0 };
  const [start_km, end_km] = hard ? kmOf(made, hard) : [0, 0];
  const spot = {
    kind: "slip" as const,
    dismount: null,
    name: SPOT_NAME,
    scattered: true,
    start_km,
    end_km,
    axis_id: null,
  };
  return {
    ...made,
    hard_spots: hard ? [spot] : [],
    edit: { changes: spans, spans, before: figures, after: figures },
  };
}
const BASE = through("ABCDEFA", "base");
const OTHER = through("AFEDCBA", "other");

let jobs: ReturnType<typeof serveHome>;

beforeEach(() => {
  jobs = serveHome();
});

/** 候補を2本作ってから、編集の要求に、描いた所を通る2本か、取り消した1本を返すようにする。 */
async function generateAndServeEdits(user: User) {
  jobs.respond([BASE, OTHER], LOOP_CONDITIONS);
  await generate(user);
  await waitFor(() => expect(candidateCards()).toHaveLength(2));
  const answers = new Map<string, RouteCandidate[]>();
  onBackend("POST", "/api/routes/generate", ({ body }) => {
    const { edit } = body as RouteGenerateRequest;
    const id = `edit-${answers.size}`;
    answers.set(
      id,
      edit!.change.kind === "section"
        ? [edited("ABPQCDEFA", [1, 2], [1, 4], [2, 3]), edited("ABRSCDEFA", [1, 2], [1, 4])]
        : [edited("ABCDEFA", [0, 0], [0, 0])],
    );
    return Response.json({ job_id: id });
  });
  onBackend("GET", "/api/routes/generate/:id", ({ path: url }) =>
    Response.json({
      status: "done",
      result: {
        routes: answers.get(url.split("/").at(-1)!),
        conditions: makeGenerationConditions(),
        no_candidates_reason: null,
        notices: [],
        has_more: false,
      },
    }),
  );
}

const press = (user: User, name: string | RegExp) => user.click(screen.getByRole("button", { name }));
const EDIT = translate("route.edit.heading");
const TAKE = translate("route.edit.take");
const UNDO = translate("route.edit.undo");
const EDITED = translate("route.edit.edited", { number: "1" });
const optionName = (number: number) => translate("route.edit.option", { number: String(number) });
/** 並んだ候補のカード（先頭は「現在」）。 */
const optionCards = () =>
  within(screen.getByRole("list", { name: translate("route.edit.optionList") }))
    .getAllByRole("button")
    .filter((button) => button.hasAttribute("aria-pressed"));
/** 選んでいるカードの、並びの番号。 */
const chosenCard = () => optionCards().findIndex((card) => card.getAttribute("aria-pressed") === "true");
/** 地図にそのまま（薄めずに）描いた線。 */
const plainLines = () =>
  mapOnScreen()
    .sourceFeatures("route-segments")
    .filter(({ properties }) => !properties?.faded)
    .map(({ geometry }) => (geometry as GeoJSON.LineString).coordinates.map(([lon, lat]) => [lon, lat]));

const pointOf = (name: string) => ({ longitude: PLACES[name][0], latitude: PLACES[name][1] });

/** 地図のルートの線を`name`の地点で押す。 */
function pressRoute(name: string) {
  const [line] = mapOnScreen().sourceFeatures("route-edit-options");
  clickMap(pointOf(name), [
    { layer: "route-edit-options-editOptionHit", properties: line.properties ?? {}, geometry: line.geometry },
  ]);
}

/** B から C までを選び、P から Q へなぞり、候補が並ぶまで待つ。 */
async function draw(user: User) {
  pressRoute("B");
  pressRoute("C");
  expect(plainLines()).toEqual([path("BC")]);
  // 置く所の例の旗は読み上げず、置いた旗は読み上げる。
  expect(screen.getByRole("img", { name: translate("route.edit.destination") })).toBeInTheDocument();
  drawing.line = { geometry: { type: "LineString", coordinates: path("PQ") } };
  act(() => drawing.finish!("line"));
  await press(user, translate("route.edit.search"));
  await screen.findByRole("list", { name: translate("route.edit.optionList") });
}

describe("ルート編集", () => {
  it("走行中に編集を始めても、走行を終えられる", async () => {
    const { user } = renderHome();
    await generateAndServeEdits(user);
    await press(user, translate("ride.mode.label"));
    await press(user, translate("ride.routePanels"));
    await press(user, EDIT);
    await press(user, translate("ride.mode.label"));
    await press(user, translate("ride.mode.end"));
    expect(screen.queryByRole("group", { name: translate("ride.bar.label") })).toBeNull();
  });

  it("読み込み直して走行に戻ったルートは、理由を出して編集を押せない", async () => {
    saveRideRoute(RIDDEN);
    saveRideProgress({ route: RIDDEN, km: null, resting: false }, Date.now());
    const { user } = renderHome();
    await screen.findByRole("group", { name: translate("ride.bar.label") });
    await press(user, translate("ride.routePanels"));
    expect(screen.getByRole("button", { name: EDIT })).toBeDisabled();
    expect(screen.getByText(translate("route.edit.refusal.noConditions"))).toBeInTheDocument();
  });

  it("始めると、候補への操作の代わりに編集の面を出し、重ねた情報と地点・区間の操作を外して、やめると元へ戻す", async () => {
    const { user } = renderHome();
    await showRoadSurface(user);
    const surfaceShown = () =>
      mapOnScreen()
        .visibleLayerIds()
        .some((id) => id.includes("surface"));
    expect(surfaceShown()).toBe(true);
    await generateAndServeEdits(user);

    clickSegment(mapOnScreen().sourceFeatures("route-segments")[0], ELSEWHERE);
    expect(selectedSectionOnMap()).not.toEqual([]);

    await press(user, EDIT);
    expect(selectedSectionOnMap()).toEqual([]);
    expect(screen.getByRole("region", { name: translate("route.edit.heading") })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: translate("common.moreMenu") })).toBeNull();
    expect(screen.queryByRole("button", { name: translate("map.overlay.listName") })).toBeNull();
    expect(screen.queryByRole("button", { name: new RegExp(`^${translate("common.burdenPaint")}`) })).toBeNull();
    expect(screen.queryByRole("button", { name: translate("ride.mode.label") })).toBeNull();
    expect(surfaceShown()).toBe(false);
    clickMap(ELSEWHERE);
    expect(marksAt(ELSEWHERE)).toEqual([]);
    clickSegment(mapOnScreen().sourceFeatures("route-segments")[0], ELSEWHERE);
    expect(selectedSectionOnMap()).toEqual([]);

    await press(user, translate("route.edit.back"));
    expect(candidateCards()).toHaveLength(2);
    expect(surfaceShown()).toBe(true);
  });

  it("始点・終点の旗は、太さを選んでいる間は下の地図に描けるようつかめず、外すとつかめる", async () => {
    const { user } = renderHome();
    await generateAndServeEdits(user);
    await press(user, EDIT);
    const flags = () => ["B", "C"].flatMap((name) => marksAt(pointOf(name))).map(({ draggable }) => draggable);
    pressRoute("B");
    expect(flags()).toEqual([true]);
    pressRoute("C");
    expect(flags()).toEqual([false, false]);
    await user.click(screen.getByRole("radio", { name: translate("map.band.widthLevel.thin") }));
    expect(flags()).toEqual([true, true]);
  });

  it("段ごとに、今することの1行と、パレットに並ぶ置けるもの・引けるものが替わり、端を置く番の間は拡大・縮小と現在地を出さない", async () => {
    const { user } = renderHome();
    await generateAndServeEdits(user);
    await press(user, EDIT);
    const palette = () =>
      within(screen.getByRole("radiogroup", { name: translate("map.band.palette") }))
        .getAllByRole("radio")
        .map((item) => item.textContent);
    const others = () =>
      [translate("map.navigation.zoomIn"), translate("map.locate.label")].filter(
        (name) => screen.queryByRole("button", { name }) !== null,
      );
    expect(screen.getByText(translate("route.edit.originTask"))).toBeInTheDocument();
    expect([palette(), others()]).toEqual([[translate("map.band.start")], []]);
    pressRoute("B");
    expect(screen.getByText(translate("route.edit.destinationTask"))).toBeInTheDocument();
    expect([palette(), others()]).toEqual([[translate("map.band.end")], []]);
    pressRoute("C");
    expect(screen.getByText(translate("map.band.task.edit"))).toBeInTheDocument();
    expect(palette()).toEqual([
      translate("map.band.waypoint"),
      translate("map.band.widthLevel.thin"),
      translate("map.band.widthLevel.middle"),
      translate("map.band.widthLevel.thick"),
    ]);
  });

  it("PC の左の列を畳むと、端は置けないので地図の操作を残し、描いた線は地図の上の「削除」で消せる", async () => {
    const { user } = renderHome();
    await generateAndServeEdits(user);
    await press(user, EDIT);
    await press(user, translate("route.panels.close"));
    expect(screen.queryByRole("radiogroup", { name: translate("map.band.palette") })).toBeNull();
    expect(screen.getByRole("button", { name: translate("map.navigation.zoomIn") })).toBeInTheDocument();

    await press(user, translate("route.panels.open"));
    pressRoute("B");
    pressRoute("C");
    await press(user, translate("route.panels.close"));
    drawing.line = { geometry: { type: "LineString", coordinates: path("PQ") } };
    act(() => drawing.finish!("line"));
    await press(user, translate("map.band.remove"));
    expect(screen.queryByRole("button", { name: translate("map.band.remove") })).toBeNull();
  });

  it("描いた所の札は、道指定の段では押せ、始点・終点を選び直している段では押せない", async () => {
    const { user } = renderHome();
    await generateAndServeEdits(user);
    await press(user, EDIT);
    pressRoute("B");
    pressRoute("C");
    drawing.line = { geometry: { type: "LineString", coordinates: path("PQ") } };
    act(() => drawing.finish!("line"));
    expect(bandTagFocusable(1)).toBe(true);
    await press(user, translate("route.edit.origin"));
    expect(bandTagFocusable(1)).toBe(false);
  });

  it("経由地を入れている間は地図を押すたびに番号の順に置き、置いた経由地を押すと「削除」で消せる", async () => {
    const { user } = renderHome();
    await generateAndServeEdits(user);
    await press(user, EDIT);
    pressRoute("B");
    pressRoute("C");
    const waypoint = (number: number) =>
      screen.queryByRole("img", { name: translate("common.pin.waypoint", { label: String(number) }) });
    const remove = () => screen.queryByRole("button", { name: translate("map.band.remove") });
    clickMap(pointOf("P"));
    expect(waypoint(1)).toBeNull();

    await user.click(screen.getByRole("radio", { name: translate("map.band.waypoint") }));
    clickMap(pointOf("P"));
    clickMap(pointOf("Q"));
    expect(waypoint(2)).not.toBeNull();
    expect(remove()).toBeNull();
    await user.click(waypoint(1)!);
    await user.click(remove()!);
    expect(waypoint(2)).toBeNull();
    expect(marksAt(pointOf("Q"))).toHaveLength(1);

    // 押して選ぶと足す操作は切れるので、地図を押しても増えない。
    clickMap(pointOf("P"));
    expect(waypoint(2)).toBeNull();
  });

  it("描いた所を通る候補が並び、カード・地図の線・名前の札のどれを押しても選べ、選んだ道だけをそのまま描く", async () => {
    const { user } = renderHome();
    await generateAndServeEdits(user);
    await press(user, EDIT);
    await draw(user);

    expect(optionCards()).toHaveLength(3);
    expect(chosenCard()).toBe(1);
    expect(plainLines()).toContainEqual(path("PQ"));

    await user.click(optionCards()[2]);
    expect(chosenCard()).toBe(2);
    expect(plainLines()).toContainEqual(path("RS"));
    expect(plainLines()).not.toContainEqual(path("PQ"));

    // 地図の線は並びの順（現在・1番目・2番目の候補）。
    const [now] = mapOnScreen().sourceFeatures("route-edit-options");
    clickMap(ELSEWHERE, [
      { layer: "route-edit-options-editOptionHit", properties: now.properties ?? {}, geometry: now.geometry },
    ]);
    expect(chosenCard()).toBe(0);
    expect(screen.getByRole("button", { name: TAKE })).toBeDisabled();

    const [tag] = screen
      .getAllByRole("button", { name: optionName(1) })
      .filter((button) => !optionCards().includes(button));
    await user.click(tag);
    expect(chosenCard()).toBe(1);
  });

  it("変更した所を、その中の難所と並べ、押した所を地図で囲む。変更を取り消すと元の道へ戻り、確定すると元のルートと重ねて出す", async () => {
    const { user } = renderHome();
    await generateAndServeEdits(user);
    await press(user, EDIT);
    await draw(user);
    await press(user, TAKE);

    const ringed = () => linesOn("route-ringed");
    const edits = () => screen.getByRole("list", { name: translate("route.edit.editList") });
    await user.click(within(edits()).getAllByRole("button")[0]);
    expect(ringed()).toEqual([path("BPQC")]);
    const spot = within(edits()).getByRole("button", { name: new RegExp(SPOT_NAME) });
    await user.click(spot);
    expect(ringed()).toEqual([path("PQ")]);
    await user.click(spot);
    expect(ringed()).toEqual([]);

    await press(user, translate("route.edit.restoreOf", { name: EDITED }));
    await waitFor(() => expect(screen.queryByRole("list", { name: translate("route.edit.editList") })).toBeNull());
    expect(screen.queryByRole("button", { name: translate("route.edit.apply") })).toBeNull();
    await press(user, UNDO);
    expect(edits()).toBeInTheDocument();

    await press(user, translate("route.edit.apply"));
    expect(candidateCards()).toHaveLength(3);
    expect(
      screen.getByRole("region", { name: translate("route.editDiff.title", { name: candidateName(0) }) }),
    ).toBeInTheDocument();
    expect(routeLinesOnMap()).toHaveLength(2);
    expect(routeLinesOnMap()).toEqual(expect.arrayContaining([path("ABCDEFA"), path("ABPQCDEFA")]));
  });
});

describe("生成した候補の難所", () => {
  it("板をたたんでいても地図の印を押すと名前を出して囲み、グラフの同じ印も選ばれる。何も無い所を押すか、別の候補を選ぶと外れる", async () => {
    useMobileLayout();
    const { user } = renderHome();
    jobs.respond([edited("ABPQCDEFA", [1, 2], [1, 4], [2, 3]), OTHER], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(2));
    const marks = () => screen.queryAllByRole("button", { name: new RegExp(SPOT_NAME) });

    await user.click(marks()[0]);
    expect(marks()[0]).toHaveTextContent(new RegExp(`${SPOT_NAME}.*mの間`));
    expect(linesOn("route-ringed")).toEqual([path("PQ")]);

    const chart = new RegExp(`^${translate("route.profile.chart")}`);
    await user.click(screen.getByRole("button", { name: chart, expanded: false }));
    expect(marks().map((mark) => mark.getAttribute("aria-pressed"))).toEqual(["true", "true"]);

    clickMap(ELSEWHERE);
    expect(linesOn("route-ringed")).toEqual([]);

    await user.click(marks()[0]);
    await user.click(candidateCards()[1]);
    expect(marks()).toEqual([]);
    expect(linesOn("route-ringed")).toEqual([]);
  });
});

describe("スマホのルート編集の画面", () => {
  it("候補の板の代わりに上の帯と下の板を出す。描く間も板から候補を探せ、変更を残して戻るときだけ確かめる", async () => {
    useMobileLayout();
    const { user } = renderHome();
    await generateAndServeEdits(user);
    const outcome = () => screen.queryByRole("region", { name: translate("route.outcome.list") });
    const sheet = () => screen.queryByRole("region", { name: translate("route.edit.heading") });
    const back = () => press(user, translate("route.edit.back"));

    await press(user, EDIT);
    expect(outcome()).toBeNull();
    expect(sheet()).toHaveAttribute("data-level", "closed");
    await back();
    expect(outcome()).not.toBeNull();

    await press(user, EDIT);
    await draw(user);
    // 板をたたんだまま地図の印を押し、板を開いても選んだまま。
    expect(sheet()).toHaveAttribute("data-level", "closed");
    await user.click(screen.getByRole("button", { name: new RegExp(SPOT_NAME) }));
    await user.click(within(sheet()!).getByRole("button", { name: translate("common.bottomSheet.handle") }));
    expect(sheet()).toHaveAttribute("data-level", "open");
    // 地図の印とグラフの印は、同じ難所を指す。
    const [inChart] = within(sheet()!).getAllByRole("button", { name: new RegExp(SPOT_NAME) });
    expect(inChart).toHaveAttribute("aria-pressed", "true");

    await press(user, TAKE);
    await back();
    const dialog = screen.getByRole("dialog", { name: translate("route.edit.discardTitle") });
    await user.click(within(dialog).getByRole("button", { name: translate("common.cancel") }));
    expect(sheet()).not.toBeNull();
    await back();
    await press(user, translate("route.edit.discardConfirm"));
    expect(outcome()).not.toBeNull();
  });
});
