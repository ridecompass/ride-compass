// 「ルートの候補」の中身（`features/route/RouteOutcome/RouteOutcome.tsx`）を描く足場。結果の状態（`useRouteResults`の戻り値）は
// 選んだ候補・編集をそろえて値で組み、操作は記録するだけにする。画面の設定は使うテストが
// `testing/backendServer.ts: serveClientConfig`で、費用の軸の一覧は`testing/backendServer.ts: serveCostAxisCatalog`で与える。
// `FAST`の内訳の軸は、その既定の一覧（登坂と振動）の軸。
import { render } from "@testing-library/react";
import type { ComponentProps } from "react";
import { vi } from "vitest";

import RouteOutcome from "@/features/route/RouteOutcome/RouteOutcome";
import { routeListEntries } from "@/features/route/routeTabLabel";
import type { EditedRoute, RouteResults } from "@/features/route/useRouteResults";
import { candidatePenaltyFields, makeRouteCandidate } from "@/testing/routeFixtures";
import { IDLE_GENERATION } from "@/testing/routeForm";
import type { RouteCandidate } from "@/types/route";

export function route(id: string, overrides: Partial<RouteCandidate> = {}): RouteCandidate {
  return makeRouteCandidate({ id, direction_label: id, ...overrides });
}

export const FAST = route("fast", {
  distance_km: 10,
  estimated_duration_seconds: 1800,
  ...candidatePenaltyFields({ ascent: 240, vibration: 60 }, 10),
});
export const SLOW = route("slow", { distance_km: 20, estimated_duration_seconds: 2520 });

export function resultsOf(
  state: Partial<
    Pick<
      RouteResults,
      "generated" | "selectedRouteId" | "reusedRouteId" | "selectedRouteSegment" | "sort" | "distanceGoalKm"
    >
  > & { edits?: Omit<EditedRoute, "origin">[] } = {},
): RouteResults {
  const generated = state.generated ?? [];
  const edits = (state.edits ?? []).map((edit, at, all) => ({
    ...edit,
    origin: [...generated, ...all.map(({ route }) => route)].find(({ id }) => id === edit.originId)!,
  }));
  const routes = [...generated, ...edits.map((edit) => edit.route)];
  const selectedRouteId = state.selectedRouteId ?? null;
  const selectedCandidate = routes.find((candidate) => candidate.id === selectedRouteId) ?? null;
  const edit = edits.find((item) => item.route.id === selectedRouteId);
  const sort = state.sort ?? "recommended";
  const distanceGoalKm = state.distanceGoalKm ?? null;
  const entries = routeListEntries(generated, edits, sort, distanceGoalKm);
  return {
    routes,
    hasRoutes: routes.length > 0,
    generated,
    edits,
    entries,
    sort,
    setSort: vi.fn(),
    distanceGoalKm,
    nameOf: (routeId) => entries.find((entry) => entry.route.id === routeId)?.name ?? "",
    selectedRouteId,
    reusedRouteId: state.reusedRouteId ?? null,
    selectedCandidate,
    shownCandidate: selectedCandidate ?? routes[0] ?? null,
    selectedEdit: edit ?? null,
    hasDetail: (selectedCandidate?.segments.length ?? 0) > 0,
    selectedRouteSegment: state.selectedRouteSegment ?? null,
    selectSegment: vi.fn(),
    focusedSpots: [],
    focusSpot: vi.fn(),
    setSegmentOutsideMap: vi.fn(),
    segmentOnMap: { outside: false, onShow: vi.fn() },
    replaceWithGenerated: vi.fn(),
    news: new Map(),
    clearNews: vi.fn(),
    mergeMore: vi.fn(),
    addEdit: vi.fn(),
    clear: vi.fn(),
    selectRoute: vi.fn(),
    showRoute: vi.fn(),
    focusRoute: vi.fn(),
    selectReused: vi.fn(),
  };
}

export type Generation = ComponentProps<typeof RouteOutcome>["generation"];

export function generationOf(overrides: Partial<Generation> = {}): Generation {
  return { ...IDLE_GENERATION, destinationCorrected: false, notices: [], more: null, ...overrides };
}

export function renderOutcome({
  results = resultsOf(),
  generation = generationOf(),
}: {
  results?: RouteResults;
  generation?: Generation;
} = {}) {
  const ui = (shown: RouteResults) => (
    <RouteOutcome results={shown} generation={generation} edit={{ panel: null, refusal: null }} />
  );
  const view = render(ui(results));
  /** 結果を差し替えて描き直す（候補を選び直したときのように、部品の状態は持ち越す）。 */
  const rerender = (next: RouteResults) => view.rerender(ui(next));
  return { results, rerender };
}
