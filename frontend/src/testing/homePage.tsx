// トップページ（`app/page.tsx`）を描いて操る足場。backend の応答と位置情報を置き、ページを描いて地図を読み込ませ、
// 地図と「ルート設定」「ルートの候補」の操作をまとめる。地図は`maplibre-gl`を`@/testing/maplibre`の代役へ差し替えた
// テストの中で使う（差し替えはテストのファイルが`vi.mock`で宣言する）。
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, onTestFinished, vi } from "vitest";

import Home from "@/app/page";
import { ACCOUNT_KEY } from "@/hooks/useAccountStatus";
import { translate } from "@/i18n/config";
import { getQueryClient } from "@/lib/queryClient";
import { accountStatus } from "@/testing/accountStatus";
import {
  onBackend,
  onSameOrigin,
  serveClientConfig,
  serveCostAxisCatalog,
  serveTimeFrames,
} from "@/testing/backendServer";
import { clientConfigResponse, roadClass, roadClassCatalog, roadMapLayer } from "@/testing/clientConfig";
import { serveGenerationJobs } from "@/testing/generationJobs";
import { installGeolocation } from "@/testing/geolocation";
import { TAP_CONFIRM_MS } from "@/features/map/MapView/tapConfirm";
import { mapOnScreen, type PointedFeature } from "@/testing/maplibre";
import { makeGenerationConditions, makeRouteCandidate, makeRouteSegment } from "@/testing/routeFixtures";
import type { Coordinates, RouteCandidate, SpotPlacement } from "@/types/route";
import type { AmedasObservation, GridPointToday } from "@/types/weather";

export const HERE: Coordinates = { latitude: 35.7, longitude: 139.7 };
export const DESTINATION: Coordinates = { latitude: 35.6, longitude: 139.73 };
export const ELSEWHERE: Coordinates = { latitude: 35.65, longitude: 139.72 };
/** 上の地点もテストのルートも入らない、地図の見えている範囲（`moveTo`で置く）。 */
export const FAR_VIEW = { west: 140, south: 36, east: 140.1, north: 36.1 } as const;

/** 路面の層の唯一の区分の、明るい地図と暗い地図の上の色。 */
export const ROAD_CLASS_COLOR = { light: "#123456", dark: "#abcdef" } as const;

const CLIENT_CONFIG = clientConfigResponse({
  // 道路のレイヤーは画面の設定が配る道の線の層で、一覧から出せる層が1つあればよい。
  road_classes: roadClassCatalog({
    map_layers: [
      roadMapLayer("surface", {
        label: "路面の種類",
        category: "roadCondition",
        classes: [roadClass("paved", { color: ROAD_CLASS_COLOR.light, color_on_dark: ROAD_CLASS_COLOR.dark })],
      }),
    ],
  }),
});

// 実測（ここでは中身を見ない）。
const OBSERVATION: AmedasObservation = {
  station_name: "観測所",
  observed_at: "2026-01-01T12:00:00+09:00",
  temperature_c: null,
  apparent_temperature_c: null,
  wind_speed_ms: null,
  wind_direction: null,
  precipitation_10min_mm: null,
  twilight: null,
  weather_code: null,
  valid_area: null,
};

const GRID_POINT_TODAY: GridPointToday = {
  latitude: 35.75,
  longitude: 139.75,
  distance_km: 1,
  bearing_deg: 0,
  times: [],
  temperature_c: [],
  precipitation_mm: [],
  wind_speed_ms: [],
  wind_direction_deg: [],
  highest_hourly_temperature_c: null,
  lowest_hourly_temperature_c: null,
  highest_hourly_precipitation_mm: null,
  highest_hourly_wind_speed_ms: null,
  latest_run_end: "2026-01-01T00:00",
};

let jobs: ReturnType<typeof serveGenerationJobs>;

/** ページが開いてすぐ読む backend の応答と現在地（`HERE`）を置き、ルート生成のジョブの代役を返す。テストごとに呼ぶ。 */
export function serveHome() {
  window.localStorage.clear();
  installGeolocation(HERE);
  jobs = serveGenerationJobs();
  serveClientConfig(CLIENT_CONFIG);
  serveCostAxisCatalog();
  serveTimeFrames();
  onSameOrigin("GET", "/api/jma-tile/*", () => Response.json([]));
  onBackend("GET", "/api/jma-tile-index", () => Response.json({ available: false, coverage: null, elements: {} }));
  onBackend("GET", "/api/weather/amedas", () => Response.json(OBSERVATION));
  onBackend("GET", "/api/weather", () => Response.json(GRID_POINT_TODAY));
  onBackend("GET", "/api/weather/warnings", () => Response.json({ warnings: [] }));
  onBackend("GET", "/api/weather/wbgt", () => Response.json({ reading: null }));
  onBackend("GET", "/api/weather/flood-forecast", () => Response.json({ forecasts: [] }));
  onBackend("POST", "/api/weather/route-warning-timeline", () => Response.json({ areas: [] }));
  onBackend("GET", "/api/place-area", () => Response.json({ area: null }));
  onBackend("GET", "/api/place-link", ({ query }) =>
    Response.json({ url: `https://maps.example/${encodeURIComponent(String(query.name))}` }),
  );
  serveRoadsAt([]);
  return jobs;
}

/** 地図で押した所に近い道を問われたら、押した所が`at`の道を返す（ほかの所は道が無い）。道の形は`at`から東へ延ばした線。
 * 届いた問いを順に積む配列を返す。 */
export function serveRoadsAt(roads: readonly Coordinates[]) {
  return onBackend("POST", "/api/region/roads-at", ({ body }) => {
    const pressed = body as { longitude: number; latitude: number };
    const found = roads.filter((at) => at.longitude === pressed.longitude && at.latitude === pressed.latitude);
    return Response.json(
      found.map((at) => ({
        properties: { feature_key: "1-0" },
        layers: {},
        shape: [
          [at.longitude, at.latitude],
          [at.longitude + 0.001, at.latitude],
        ],
        travel_along: true,
        travel_against: true,
      })),
    );
  });
}

/** そのテストの間、スマホの配置にする。 */
export function useMobileLayout() {
  document.documentElement.style.setProperty("--is-mobile", "1");
  onTestFinished(() => {
    document.documentElement.style.removeProperty("--is-mobile");
  });
}

export function route(id: string, overrides: Partial<RouteCandidate> = {}): RouteCandidate {
  return makeRouteCandidate({ id, direction_label: id, ...overrides });
}

const SEGMENT = makeRouteSegment({ start_latitude: 35.7, start_longitude: 139.7, distance_km: 1 });
export const FIRST = route("first", {
  estimated_duration_seconds: 1800,
  segments: [SEGMENT],
  geometry: {
    type: "LineString",
    coordinates: [
      [139.7, 35.7],
      [139.71, 35.7],
    ],
  },
});
export const SECOND = route("second", {
  estimated_duration_seconds: 2400,
  geometry: {
    type: "LineString",
    coordinates: [
      [139.7, 35.7],
      [139.7, 35.71],
    ],
  },
});

// 東へ1km進む区間1つで、計画では4分かかるルート。走行モードのテストで、現在地をその真ん中（`RIDDEN_MIDDLE`）に置く。
export const RIDDEN = route("ridden", {
  segments: [
    makeRouteSegment({
      start_latitude: 35.7,
      start_longitude: 139.7,
      end_latitude: 35.7,
      end_longitude: 139.71,
      distance_km: 1,
      estimated_arrival_time: "2026-10-13T09:00:00+09:00",
    }),
  ],
  distance_km: 1,
  estimated_duration_seconds: 4 * 60,
});
export const RIDDEN_MIDDLE: Coordinates = { latitude: 35.7, longitude: 139.705 };

export const LOOP_CONDITIONS = makeGenerationConditions({ latitude: HERE.latitude, longitude: HERE.longitude });

/** 地図のソースに載った線の座標。 */
export function linesOn(sourceId: string): unknown[] {
  return mapOnScreen()
    .sourceFeatures(sourceId)
    .map((feature) => (feature.geometry as GeoJSON.LineString).coordinates);
}

/** 地図に引いたルートの線（候補と、選んだ候補）。 */
export function routeLinesOnMap(): unknown[] {
  const lines = [...linesOn("route-candidates"), ...linesOn("route-selected")];
  return lines.filter(
    (line, index) => lines.findIndex((other) => JSON.stringify(other) === JSON.stringify(line)) === index,
  );
}

/** 地図に出ている、選んだ区間の範囲の縁取りの線（出ていなければ空）。 */
export function selectedSectionOnMap(): unknown[] {
  const shown = mapOnScreen().visibleLayerIds().includes("route-selected-section-selectedSection");
  return shown ? linesOn("route-selected-section") : [];
}

/** 地図のその地点に置いた印。 */
export function marksAt(point: Coordinates) {
  return mapOnScreen()
    .markers()
    .filter((mark) => mark.coordinates.latitude === point.latitude && mark.coordinates.longitude === point.longitude);
}

/** 地図をタップする。`features`はそこに描かれている地物。何も無い所のタップはダブルタップの1回目でないと確かめてから受けるので、
 * 押す間だけ時計を偽にして、確かめの時まで進める。 */
export function clickMap(at: Coordinates, features: PointedFeature[] = []) {
  pressMap(() => mapOnScreen().click(at, features));
}

/** 地図の同じ所を続けて2回タップする。MapLibre はダブルクリックで地図の拡大を始め、利用者の操作で動いた出来事を出す。 */
export function doubleClickMap(at: Coordinates) {
  pressMap(() => {
    mapOnScreen().click(at);
    mapOnScreen().click(at);
    mapOnScreen().emit("movestart", { originalEvent: new MouseEvent("dblclick") });
    mapOnScreen().emit("moveend");
  });
}

function pressMap(press: () => void) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    act(() => {
      press();
      vi.advanceTimersByTime(TAP_CONFIRM_MS);
    });
  } finally {
    vi.useRealTimers();
  }
}

/** 道指定の札（帯の番号`number`）にフォーカスが移るか。押せない札は実ブラウザでは inert で止め、テスト環境は inert のうちフォーカスだけを止めるので、押せるかをこれで見る。 */
export function bandTagFocusable(number: number): boolean {
  const tag = screen.getByRole("button", {
    name: translate("map.band.magnet", { number: String(number) }),
    hidden: true,
  });
  act(() => tag.focus());
  const focused = tag === document.activeElement;
  act(() => tag.blur());
  return focused;
}

/** 地図をマウスの右ボタンで押す（指の長押しと同じく、長押しとして受ける）。 */
export function rightClickMap(at: Coordinates, features: PointedFeature[] = []) {
  act(() => mapOnScreen().rightClick(at, features));
}

/** 地図に描いた区間を押す。 */
export function clickSegment(segment: GeoJSON.Feature, at: Coordinates) {
  clickMap(at, [
    { layer: "route-segments-detailHit", properties: segment.properties ?? {}, geometry: segment.geometry },
  ]);
}

/** ログインして今の規約の版に同意した人として、地図の画面を開ける状態にする（自分の状態を読み終えた取得を置き、最初の画面を通さずに地図を描く）。
 * 最初の画面は`app/page.account.test.tsx`が見る。 */
export function signedInAndConsented() {
  getQueryClient().setQueryData(ACCOUNT_KEY, accountStatus());
}

export function renderHome() {
  const user = userEvent.setup();
  signedInAndConsented();
  const rendered = render(<Home />);
  act(() => {
    mapOnScreen().emit("style.load");
    mapOnScreen().emit("load");
  });
  return Object.assign(rendered, { user });
}

export type User = ReturnType<typeof userEvent.setup>;

/** 地点の一覧の行の名前（地点の呼び名と、置いた地点の名前）。 */
export function pointRowName(title: string, name: string) {
  return translate("route.pointRow.name", { title, name });
}

/** ルートの種類を選ぶ（スマホは「ルート生成」の左の ▼ を開いてから選ぶ）。 */
export async function chooseShape(user: User, shape: "loop" | "destination") {
  if (screen.queryByRole("radio", { name: translate(`route.shape.${shape}`) }) === null) {
    await user.click(screen.getByRole("button", { name: new RegExp(`^${translate("route.routeForm.shape")}`) }));
  }
  await user.click(screen.getByRole("radio", { name: translate(`route.shape.${shape}`) }));
}

const SPOT_LABELS = {
  origin: "map.popup.spotOrigin",
  waypoint: "map.popup.spotWaypoint",
  destination: "map.popup.spotDestination",
  save: "map.popup.spotSave",
} as const;

/** 開いている地図の小窓の、出発・経由・目的・保存のボタン。 */
export function spotButton(as: SpotPlacement) {
  return within(screen.getByRole("group", { name: translate("map.popup.spotActions") })).getByRole("button", {
    name: translate(SPOT_LABELS[as]),
  });
}

/** 地図の何も無い所`at`を押して地点の小窓を開き、ボタン`as`でそこを置く・保存する（目的地は、周回なら目的地へ向かう形に替えて置く）。 */
export async function placeOnMap(user: User, at: Coordinates, as: SpotPlacement) {
  clickMap(at);
  await user.click(spotButton(as));
}

/** 地図に表示する情報の一覧を開き、たたんで出た群（出している項目が無い群）を全部開いて、どの層の行も押せるようにする。 */
export async function openOverlayList(user: User) {
  await user.click(screen.getByRole("button", { name: translate("map.overlay.listName") }));
  const list = screen.getByRole("dialog", { name: translate("map.overlay.listName") });
  for (const heading of within(list).queryAllByRole("heading", { level: 3 })) {
    const toggle = within(heading).getByRole("button");
    if (toggle.getAttribute("aria-expanded") === "false") await user.click(toggle);
  }
}

/** 地図に表示する情報の一覧で道路のレイヤー（路面の種類）を出す。 */
export async function showRoadSurface(user: User) {
  await openOverlayList(user);
  await user.click(screen.getByRole("checkbox", { name: "路面の種類" }));
  await user.keyboard("{Escape}");
}

/** 作るボタン「ルート生成」（PC は見出し、スマホは板の下）を押し、出した要求を返す。条件を変えた後は名前に変えた印の文が続くので、頭で当てる。 */
export async function generate(user: User) {
  const before = jobs.submitted.length;
  await user.click(screen.getByRole("button", { name: new RegExp(`^${translate("route.generate.name")}`) }));
  await waitFor(() => expect(jobs.submitted).toHaveLength(before + 1));
  return jobs.submitted[before].body as Record<string, unknown>;
}

/** 「ルートの候補」の候補のカードの選ぶボタン（並び順）。 */
export function candidateCards() {
  return within(screen.getByRole("list", { name: translate("route.outcome.list") }))
    .getAllByRole("button")
    .filter((button) => button.hasAttribute("aria-pressed"));
}

/** 候補の見出しの「クリア」を押し、確認の窓で「クリア」を押す。 */
export async function clearAll(user: User, scope: HTMLElement = document.body) {
  await user.click(within(scope).getByRole("button", { name: translate("common.moreMenu") }));
  await user.click(screen.getByRole("button", { name: translate("route.outcome.clear") }));
  const dialog = screen.getByRole("dialog", { name: translate("route.outcome.clearTitle") });
  await user.click(within(dialog).getByRole("button", { name: translate("route.outcome.clearConfirm") }));
}

/** 条件の帯の「プリセット」の一覧の末から、詳細設定（PC は2枚目の板、スマホは地図の下の板の顔）を開く。 */
export async function openDetails(user: User) {
  // 区画の読み上げの名前は今のプリセットの名前まで含むので、頭で当てる。
  await user.click(
    screen.getByRole("button", { name: new RegExp(`^${translate("route.profilePicker.value", { name: "" })}`) }),
  );
  await user.click(
    screen.getByRole("button", {
      name: translate("route.profilePicker.openDetails", { details: translate("route.routeForm.details") }),
    }),
  );
}

/** 2枚目の板の「条件へ戻る」を押す（PC）。 */
export async function backToConditions(user: User) {
  await user.click(screen.getByRole("button", { name: translate("route.settingsTabs.backToGenerate") }));
}
