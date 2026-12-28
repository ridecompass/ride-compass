/**
 * `features/route/useRouteEdit.ts`——ルート編集の入口。変え方（道指定・逆回り）を選ぶ → 候補が並ぶ → 選んで変更する → 確定する、と
 * 取り消し・待ち・失敗を、返す値と送った要求で確かめる。
 *
 * ここで見ないもの:
 * - 道の選び直しと、変えた所・見比べる範囲の決め方 → backend の `tests/test_route_editing_behavior.py`
 * - 画面の操作と地図の描き方 → `app/page.routeEdit.test.tsx`
 *
 * 差し替えたもの: 生成のジョブの応答（網の層）。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { GenerationInput } from "@/features/route/generationRequest";
import { STANDARD_COST_PREFERENCE } from "@/lib/costPreference";
import { heldReplies, onBackend } from "@/testing/backendServer";
import { makeGenerationConditions, makeRouteCandidate, routeThrough, type Places } from "@/testing/routeFixtures";
import type { RoadSpan, RouteCandidate, RouteGenerateRequest } from "@/types/route";

import { useRouteEdit } from "./useRouteEdit";
import { useRouteEditLook } from "./useRouteEditLook";

// 東西に並ぶ道（A〜E）で出て、南の道（F・G）で戻る周回。C〜D の北に、別の道の地点（P〜S）がある。
const PLACES: Places = {
  A: [139.0, 35.0],
  B: [139.01, 35.0],
  C: [139.02, 35.0],
  D: [139.03, 35.0],
  E: [139.04, 35.0],
  F: [139.04, 34.98],
  G: [139.0, 34.98],
  P: [139.02, 35.004],
  Q: [139.03, 35.004],
  R: [139.02, 35.005],
  S: [139.03, 35.005],
};
const pointOf = ([longitude, latitude]: number[]) => ({ longitude, latitude });
const at = (name: string) => ({ longitude: PLACES[name][0], latitude: PLACES[name][1] });

/** 地点を順に通るルート。区間は1本1km。 */
function route(names: string, overrides: Partial<RouteCandidate> = {}): RouteCandidate {
  const km = [...names].slice(1).map(() => 1);
  return makeRouteCandidate({ id: "api", ...routeThrough(PLACES, [...names], km), ...overrides });
}
/** 編集の答えの1本。`changed`は変えた所の、前と後の範囲（km）。 */
function edited(names: string, changed: Pick<RoadSpan, "before" | "after">[], overrides: Partial<RouteCandidate> = {}) {
  const spans = changed.map((span) => ({ ...span, same: false }));
  const figures = { distance_km: 1, estimated_duration_seconds: 180, burden_seconds: 20 };
  return route(names, {
    edit: { changes: spans, spans, before: figures, after: { ...figures, distance_km: 3 } },
    ...overrides,
  });
}
/** C〜D を北の道へ替える。 */
const NORTH = [{ before: [2, 3], after: [2, 5] }] satisfies Pick<RoadSpan, "before" | "after">[];
const pathOf = (candidate: RouteCandidate | null | undefined) => candidate?.node_ids.join("");

const LOOP = route("ABCDEFGA", { id: "loop" });
const BAND = { path: [at("P"), at("Q")], widthM: 100 };
const BASIS: GenerationInput = {
  origin: at("A"),
  distanceKm: 10,
  maxRoutes: 8,
  assumedSpeedKmh: 20,
  startTime: new Date("2026-10-01T00:00:00Z"),
  roadAvoidance: {},
  costPreference: STANDARD_COST_PREFERENCE,
  waypoints: [],
  destination: null,
  rideBands: [],
  startTimePinned: false,
};

/** 変え方ごとの、編集の要求への答え。 */
let answers: Record<NonNullable<RouteGenerateRequest["edit"]>["change"]["kind"], RouteCandidate[]>;
let submitted: { body: unknown }[];

beforeEach(() => {
  const spot = { axis_id: "vibration", elevation_gain_m: 0, steepest_percent: 0, stop_count: 0 };
  const hard_spots = [
    { ...spot, start_km: 0, end_km: 1 },
    { ...spot, start_km: 3, end_km: 4 },
  ];
  answers = {
    draw: [edited("ABCPQDEFGA", NORTH, { hard_spots }), edited("ABCRSDEFGA", NORTH)],
    reverse: [edited("AGFEDCBA", [{ before: [7, 0], after: [0, 7] }])],
    restore: [edited("ABCDEFGA", [])],
  };
  const jobs = new Map<string, RouteCandidate[]>();
  submitted = onBackend("POST", "/api/routes/generate", ({ body }) => {
    const id = `job-${jobs.size}`;
    jobs.set(id, answers[(body as RouteGenerateRequest).edit!.change.kind]);
    return Response.json({ job_id: id });
  });
  onBackend("GET", "/api/routes/generate/:id", ({ path }) => {
    const routes = jobs.get(path.split("/").at(-1)!)!;
    const no_candidates_reason = routes.length > 0 ? null : "別の道がありません";
    return Response.json({
      status: "done",
      result: { routes, conditions: makeGenerationConditions(), no_candidates_reason },
    });
  });
});

const requests = () => submitted.map(({ body }) => body as RouteGenerateRequest);

type Props = Pick<Parameters<typeof useRouteEdit>[0], "routes" | "generatedInput" | "hasSelectedRoute">;
const PROPS: Props = { routes: [LOOP], generatedInput: BASIS, hasSelectedRoute: true };

function startEdit(props: Partial<Props> = {}) {
  const onApplied = vi.fn();
  const onShowWhole = vi.fn();
  const rendered = renderHook(
    (p: Props) => {
      const edit = useRouteEdit({ ...p, onApplied, onShowWhole });
      return { ...edit, look: useRouteEditLook(edit.panel) };
    },
    {
      initialProps: { ...PROPS, ...props },
    },
  );
  act(() => rendered.result.current.start("loop"));
  const view = () => rendered.result.current;
  const panel = () => view().panel!;
  const settled = () => waitFor(() => expect(panel().busy).toBeNull());
  return {
    ...rendered,
    onApplied,
    onShowWhole,
    view,
    panel,
    settled,
    /** 線を描いて、候補が並ぶか、無いと分かるまで待つ。 */
    async draw() {
      act(() => panel().onDraw());
      act(() => view().draw.onDrawn(BAND));
      await settled();
    },
    async reverse() {
      act(() => panel().onReverse());
      await settled();
    },
    take: () => act(() => panel().onTake()),
  };
}

describe("道指定", () => {
  it("描くと1回だけ頼み、返った候補を今の道のあとに返った順に並べて1番目を選ぶ。変更すると見せるルートが替わり、確定すると編集を終えて渡す", async () => {
    const edit = startEdit();
    act(() => edit.panel().onDraw());
    expect(edit.view().draw.drawing).toBe(true);
    act(() => edit.view().draw.onDrawn(BAND));
    expect(edit.view().draw.drawing).toBe(false);
    await edit.settled();

    expect(requests()).toHaveLength(1);
    expect(requests()[0].edit).toEqual({
      edge_ids: LOOP.edge_ids,
      base_edge_ids: LOOP.edge_ids,
      change: { kind: "draw", band: { kind: "ride_band", path: BAND.path, width_m: BAND.widthM } },
    });
    const options = edit.panel().options!;
    expect(options.map(({ shape }) => pathOf(shape.current))).toEqual(["ABCDEFGA", "ABCPQDEFGA", "ABCRSDEFGA"]);
    expect(options.map(({ now }) => now)).toEqual([true, false, false]);
    expect(options.map(({ range }) => [range.loKm, range.hiKm])).toEqual([
      [2, 3],
      [2, 5],
      [2, 5],
    ]);
    expect(options.map(({ section }) => section.distance_km)).toEqual([1, 3, 3]);
    expect(edit.panel().chosen).toBe(options[1]);
    expect(pathOf(edit.view().shownRoute)).toBe("ABCPQDEFGA");
    // 難所は、見比べる範囲に掛かるものだけを出す。
    expect(edit.panel().spots.map(({ start_km }) => start_km)).toEqual([3]);

    act(() => edit.panel().onChoose(options[2].shape.current.id));
    expect(pathOf(edit.view().shownRoute)).toBe("ABCRSDEFGA");
    edit.take();
    expect(edit.panel()).toMatchObject({ options: null, changed: true, changeCount: 1 });
    expect(edit.panel().edits).toMatchObject(NORTH);

    act(() => edit.panel().onApply());
    expect(edit.view().editingRoute).toBeNull();
    expect(edit.onApplied).toHaveBeenCalledTimes(1);
    const [applied, originId] = edit.onApplied.mock.calls[0];
    expect(originId).toBe("loop");
    expect(pathOf(applied)).toBe("ABCRSDEFGA");
  });

  it("候補が無ければ、並べずに理由を出し、描き直せる", async () => {
    answers.draw = [];
    const edit = startEdit();
    await edit.draw();
    expect(edit.panel()).toMatchObject({ options: null, error: "別の道がありません" });
    act(() => edit.panel().onDraw());
    expect(edit.panel().error).toBeNull();
  });

  it("変えた所に長さが無くても、そこに札を置いて囲める", async () => {
    answers.draw = [edited("ABCDEFGA", [{ before: [1, 3], after: [1, 1] }])];
    const edit = startEdit();
    await edit.draw();
    edit.take();
    act(() => edit.panel().onFocus(0));
    const { tags, ringed } = edit.view().look!;
    expect(tags[0].at[0]).toBeCloseTo(PLACES.B[0]);
    expect(ringed!.length).toBeGreaterThan(1);
  });

  it("既にある候補と同じ道にして確定すると、その候補を渡す", async () => {
    const same = route("ABCPQDEFGA", { id: "same" });
    const edit = startEdit({ routes: [LOOP, same] });
    await edit.draw();
    edit.take();
    act(() => edit.panel().onApply());
    expect(edit.onApplied).toHaveBeenCalledWith(same, null);
  });
});

describe("逆回り", () => {
  it("ルート全体が変わる候補を1つ並べて全体を見せる。変更したあとにもう一度押すと、頼み直さずに元の向きへ戻す", async () => {
    const edit = startEdit();
    await edit.reverse();
    const [, option] = edit.panel().options!;
    expect(edit.panel().options).toHaveLength(2);
    expect(pathOf(option.shape.current)).toBe("AGFEDCBA");
    expect(option).toMatchObject({ whole: true, shape: { reversed: true }, range: { loKm: 0, hiKm: 7 } });
    const { change } = requests()[0].edit!;
    expect(change).toMatchObject({ kind: "reverse", band: { path: LOOP.geometry.coordinates.map(pointOf).reverse() } });
    expect(edit.onShowWhole).toHaveBeenCalledWith(option.shape.current.geometry.coordinates);
    edit.take();
    expect(edit.panel()).toMatchObject({ reversed: true, edits: [] });

    const sent = submitted.length;
    await edit.reverse();
    expect(submitted).toHaveLength(sent);
    expect(edit.panel()).toMatchObject({ reversed: false, changed: false });
  });

  it("目的地までのルートでは押せない", () => {
    expect(startEdit({ generatedInput: { ...BASIS, destination: at("E") } }).panel().canReverse).toBe(false);
  });

  it("逆回りでは、置いた経由地を逆の順に送り、そのあとの道指定でも逆の順のまま送る", async () => {
    const waypoints = [at("B"), at("F")];
    const edit = startEdit({ generatedInput: { ...BASIS, waypoints } });
    await edit.reverse();
    edit.take();
    await edit.draw();
    expect(requests().map((request) => request.waypoints)).toEqual([
      [at("F"), at("B")],
      [at("F"), at("B")],
    ]);
    // 逆回りにした後は、変えた所を逆回りのルートと比べて数える。
    expect(requests()[1].edit!.base_edge_ids).toEqual(answers.reverse[0].edge_ids);
  });
});

describe("戻す", () => {
  it("候補が並ぶ間の「1つ戻す」は変え方を選ぶ所へ、変更したあとの「1つ戻す」は変える前の形へ戻し、「全部戻す」は始めの形へ戻す。数えるのはルートを変えた回数だけ", async () => {
    const edit = startEdit();
    expect(edit.panel()).toMatchObject({ canUndo: false, changeCount: 0 });
    act(() => edit.panel().onDraw());
    expect(edit.panel()).toMatchObject({ canUndo: true, changeCount: 0 });
    await edit.draw();
    expect(edit.panel()).toMatchObject({ canUndo: true, changeCount: 0 });
    act(() => edit.panel().onUndo());
    expect(edit.panel()).toMatchObject({ options: null, canUndo: false, changed: false });

    await edit.draw();
    edit.take();
    await edit.reverse();
    edit.take();
    expect(edit.panel().changeCount).toBe(2);
    act(() => edit.panel().onUndo());
    expect(edit.panel()).toMatchObject({ reversed: false, changeCount: 1 });
    expect(pathOf(edit.view().shownRoute)).toBe("ABCPQDEFGA");

    await edit.reverse();
    edit.take();
    act(() => edit.panel().onReset());
    expect(edit.panel()).toMatchObject({ reversed: false, changeCount: 0, changed: false });
    expect(pathOf(edit.view().shownRoute)).toBe("ABCDEFGA");
  });

  it("変更した所を1つだけ取り消すと、その番号の取り消しを頼み、返ったルートに替える", async () => {
    const edit = startEdit();
    await edit.draw();
    edit.take();
    act(() => edit.panel().onRestore(0));
    await edit.settled();
    expect(requests().at(-1)!.edit!.change).toEqual({ kind: "restore", index: 0 });
    expect(edit.panel()).toMatchObject({ changed: false, edits: [], changeCount: 2 });
  });
});

describe("待ちと失敗", () => {
  it("失敗したら、頼み直さずに理由を出し、今の形を残す", async () => {
    const refused = onBackend("POST", "/api/routes/generate", () =>
      Response.json({ detail: "作れません" }, { status: 422 }),
    );
    const edit = startEdit();
    await edit.reverse();
    expect(refused).toHaveLength(1);
    expect(edit.panel()).toMatchObject({ error: "作れません", options: null, changed: false });
  });

  it("待つ間に編集をやめて始め直しても、前に頼んだ結果を当てない", async () => {
    const held = heldReplies(() => Response.json({ status: "failed", error: "テストが終わった" }));
    onBackend("GET", "/api/routes/generate/:id", held.reply);
    const cancelled = onBackend("DELETE", "/api/routes/generate/:id", () => new Response(null, { status: 204 }));
    const edit = startEdit();
    act(() => edit.panel().onReverse());
    expect(edit.panel().busy).not.toBeNull();
    await waitFor(() => expect(submitted).toHaveLength(1));
    act(() => edit.panel().onCancel());
    act(() => edit.view().start("loop"));
    await waitFor(() => expect(cancelled).toHaveLength(1));
    expect(edit.panel()).toMatchObject({ busy: null, options: null, error: null });
  });
});

describe("始めと終わり", () => {
  it.each([
    ["生成の入力が無い", { generatedInput: null }],
    ["候補を選んでいない", { hasSelectedRoute: false }],
  ])("%s間は始められない", (_, props) => {
    expect(startEdit(props).view().canStart).toBe(false);
  });

  it("候補を作り直すと、編集が終わる", () => {
    const edit = startEdit();
    expect(edit.view().editingRoute).toBe(LOOP);
    edit.rerender({ ...PROPS, generatedInput: { ...BASIS } });
    expect(edit.view().editingRoute).toBeNull();
  });
});
