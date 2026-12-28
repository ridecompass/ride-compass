/**
 * `features/route/useRouteEdit.ts`——ルート編集の入口。変え方（道指定・逆回り）を選ぶ → 候補が並ぶ → 選んで変更する → 確定する、と
 * 取り消し・待ち・失敗を、返す値と送った要求で確かめる。
 *
 * ここで見ないもの:
 * - 描いた線を当てる範囲と、候補の取り出し方 → `drawnSearch.test.ts`。逆回りの要求の中身 → `reverseRequest.test.ts`
 * - 画面の操作と地図の描き方 → `app/page.routeEdit.test.tsx`
 *
 * 差し替えたもの: 生成のジョブの応答（網の層）。混み合って断られた後の待ちだけ、時計を偽にする。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GenerationInput } from "@/features/route/generationRequest";
import { STANDARD_COST_PREFERENCE } from "@/lib/costPreference";
import { heldReplies, onBackend } from "@/testing/backendServer";
import { makeGenerationConditions, makeRouteCandidate, routeThrough, type Places } from "@/testing/routeFixtures";
import type { RouteCandidate, RouteGenerateRequest } from "@/types/route";

import { MAX_DETOURS } from "./drawnSearch";
import { useRouteEdit } from "./useRouteEdit";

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
const at = (name: string) => ({ longitude: PLACES[name][0], latitude: PLACES[name][1] });

function route(names: string, overrides: Partial<RouteCandidate> = {}): RouteCandidate {
  return makeRouteCandidate({ id: "api", ...routeThrough(PLACES, [...names]), ...overrides });
}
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

/** 探す要求への答え（届いた順。尽きたら最後のもの）。 */
let searches: RouteCandidate[][];
/** 逆回りの要求への答え。 */
let turned: RouteCandidate[];
let submitted: { body: unknown }[];
/** 失敗させる、Edge id列をつなぐ要求の残りの数。 */
let failingEvaluations: number;

/** Edge id列をつなぐ要求には、その道を評価した1本を返す。 */
function answerTo(request: RouteGenerateRequest): RouteCandidate[] {
  if (request.spliced_edge_ids) {
    const edges = request.spliced_edge_ids;
    return [
      route(edges[0][0] + edges.map((edge) => edge[2]).join(""), { cost_seconds: edges.includes("C-R") ? 2 : 1 }),
    ];
  }
  if (request.destination) return searches.length > 1 ? searches.shift()! : searches[0];
  return turned;
}

beforeEach(() => {
  searches = [[route("BCPQDE", { cost_seconds: 1 }), route("BCRSDE", { cost_seconds: 2 })]];
  turned = [route("AGFEDCBA", { waypoint_distances_km: [1, 2, 3, 4] })];
  failingEvaluations = 0;
  const jobs = new Map<string, RouteCandidate[]>();
  submitted = onBackend("POST", "/api/routes/generate", ({ body }) => {
    const request = body as RouteGenerateRequest;
    if (request.spliced_edge_ids && failingEvaluations-- > 0) return Response.json({ detail: "失敗" }, { status: 500 });
    const id = `job-${jobs.size}`;
    jobs.set(id, answerTo(request));
    return Response.json({ job_id: id });
  });
  onBackend("GET", "/api/routes/generate/:id", ({ path }) =>
    Response.json({
      status: "done",
      result: {
        routes: jobs.get(path.split("/").at(-1)!),
        conditions: makeGenerationConditions(),
        no_candidates_reason: null,
      },
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
});

const requests = () => submitted.map(({ body }) => body as RouteGenerateRequest);

type Props = Pick<Parameters<typeof useRouteEdit>[0], "routes" | "generatedInput" | "hasSelectedRoute">;
const PROPS: Props = { routes: [LOOP], generatedInput: BASIS, hasSelectedRoute: true };

function startEdit(props: Partial<Props> = {}) {
  const onApplied = vi.fn();
  const onShowWhole = vi.fn();
  const rendered = renderHook((p: Props) => useRouteEdit({ ...p, onApplied, onShowWhole }), {
    initialProps: { ...PROPS, ...props },
  });
  act(() => rendered.result.current.start("loop"));
  const view = () => rendered.result.current;
  const panel = () => view().panel!;
  // 候補を並べるまでに要求を何度か続けて送るので、負荷の高い機械でも届く長さを待つ。
  const settled = () => waitFor(() => expect(panel().busy).toBeNull(), { timeout: 5000 });
  return {
    ...rendered,
    onApplied,
    onShowWhole,
    view,
    panel,
    settled,
    /** 線を描いて、候補が並ぶか、無いと分かるまで待つ。 */
    async draw(widthM = BAND.widthM) {
      act(() => panel().onDraw());
      act(() => view().draw.drawn({ ...BAND, widthM }));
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
  it("描くと、今の道とそこを通る別の道を並べて1番目を選ぶ。変更すると見せるルートが替わり、確定すると編集を終えて渡す", async () => {
    const edit = startEdit();
    act(() => edit.panel().onDraw());
    expect(edit.view().draw.drawing).toBe(true);
    act(() => edit.view().draw.drawn(BAND));
    expect(edit.view().draw.drawing).toBe(false);
    await edit.settled();

    const options = edit.panel().options!;
    expect(options.map(({ shape }) => pathOf(shape.current))).toEqual(["ABCDEFGA", "ABCPQDEFGA", "ABCRSDEFGA"]);
    expect(options.map(({ now }) => now)).toEqual([true, false, false]);
    // どの候補も、同じ地点（C）から同じ地点（D）までを見比べる。
    for (const { range } of options) {
      const nodeAt = (km: number) =>
        range.route.node_ids[
          range.route.edge_point_offsets.findIndex(
            (offset) => Math.abs(range.route.point_distances_m[offset] / 1000 - km) < 1e-9,
          )
        ];
      expect([nodeAt(range.loKm), nodeAt(range.hiKm)]).toEqual(["C", "D"]);
    }
    expect(edit.panel().chosen).toBe(options[1]);
    expect(pathOf(edit.view().shownRoute)).toBe("ABCPQDEFGA");

    act(() => edit.panel().onChoose(options[2].shape.current.id));
    expect(pathOf(edit.view().shownRoute)).toBe("ABCRSDEFGA");
    edit.take();
    expect(edit.panel()).toMatchObject({ options: null, changed: true, changeCount: 1 });
    expect(edit.panel().edits).toHaveLength(1);

    act(() => edit.panel().onApply());
    expect(edit.view().editingRoute).toBeNull();
    expect(edit.onApplied).toHaveBeenCalledTimes(1);
    const [applied] = edit.onApplied.mock.calls[0];
    expect(applied.originId).toBe("loop");
    expect(pathOf(applied.created)).toBe("ABCRSDEFGA");
  });

  it("候補が足りる間は1回だけ探し、足りなければ通らせる点を変えて探し足す", async () => {
    searches = [[route("BCDE")], [route("BCPQDE")], [route("BCRSDE")]];
    const edit = startEdit();
    await edit.draw();
    const searched = requests().filter(({ destination }) => destination);
    expect(searched).toHaveLength(MAX_DETOURS);
    expect(edit.panel().options).toHaveLength(3);
  });

  it("今と違う道が無ければ、候補を並べずに理由を出し、描き直せる", async () => {
    searches = [[route("BCDE")]];
    const edit = startEdit();
    await edit.draw();
    expect(edit.panel()).toMatchObject({ options: null, error: expect.stringMatching(/./) });
    act(() => edit.panel().onDraw());
    expect(edit.panel().error).toBeNull();
  });

  it("出発地をまたいで描いたら、探さずに理由を出す", async () => {
    const edit = startEdit();
    act(() => edit.panel().onDraw());
    act(() => edit.view().draw.drawn({ ...BAND, path: [at("G"), at("A"), at("B")] }));
    await edit.settled();
    expect(edit.panel()).toMatchObject({ options: null, error: expect.stringMatching(/出発地/) });
    expect(requests()).toHaveLength(0);
  });

  it("描いた所の手前にある経由地は、引き直す範囲に入れない", async () => {
    const [toC] = LOOP.edge_point_offsets.slice(2).map((offset) => LOOP.point_distances_m[offset] / 1000);
    searches = [[route("CPQDE")]];
    const edit = startEdit({ routes: [{ ...LOOP, waypoint_distances_km: [toC] }] });
    await edit.draw();
    expect(requests()[0]).toMatchObject(at("C"));
  });

  it("候補のうち1本の評価が失敗しても、評価できた候補を並べる", async () => {
    failingEvaluations = 1;
    const edit = startEdit();
    await edit.draw();
    expect(edit.panel()).toMatchObject({ error: null, options: [{ now: true }, { now: false }] });
  });

  it("寄り道を外しただけの形になっても、外した所に札を置いて囲める", async () => {
    const spur = route("ABCBDEFGA", { id: "loop" });
    const edit = startEdit({ routes: [spur] });
    // 描いた幅を広げ、寄り道の無いまっすぐな道も描いた所を通ると数えさせる。
    for (const answer of ["BPQDE", "BDE"]) {
      searches = [[route(answer)]];
      await edit.draw(1000);
      edit.take();
    }
    expect(pathOf(edit.view().shownRoute)).toBe("ABDEFGA");
    const index = edit.panel().spots.length;
    act(() => edit.panel().onFocus(index));
    const { tags, ringed } = edit.view().look!;
    expect(tags[index].at[0]).toBeCloseTo(PLACES.B[0]);
    expect(ringed!.length).toBeGreaterThan(1);
  });

  it("既にある候補と同じ道にして確定すると、その候補を渡す", async () => {
    const same = route("ABCPQDEFGA", { id: "same" });
    const edit = startEdit({ routes: [LOOP, same] });
    await edit.draw();
    edit.take();
    act(() => edit.panel().onApply());
    expect(edit.onApplied).toHaveBeenCalledWith({ existingRoute: same });
  });
});

describe("逆回り", () => {
  it("ルート全体が変わる候補を1つ並べて全体を見せ、足した経由地は候補に残さない。もう一度押すと、頼み直さずに元の向きへ戻す", async () => {
    const edit = startEdit();
    await edit.reverse();
    const [, option] = edit.panel().options!;
    expect(edit.panel().options).toHaveLength(2);
    expect(pathOf(option.shape.current)).toBe("AGFEDCBA");
    expect(option).toMatchObject({ whole: true, shape: { reversed: true, current: { waypoint_distances_km: [] } } });
    expect(edit.onShowWhole).toHaveBeenCalledWith(option.shape.current.geometry.coordinates);
    edit.take();
    expect(edit.panel()).toMatchObject({ reversed: true, edits: [] });

    const sent = submitted.length;
    await edit.reverse();
    expect(submitted).toHaveLength(sent);
    edit.take();
    expect(edit.panel()).toMatchObject({ reversed: false, changed: false });
  });

  it("目的地までのルートでは押せない", () => {
    expect(startEdit({ generatedInput: { ...BASIS, destination: at("E") } }).panel().canReverse).toBe(false);
  });

  it("逆回りにした後の評価では、置いた経由地を逆の順に送る", async () => {
    const waypoints = [at("B"), at("F")];
    turned = [route("AGFEDCBA")];
    const edit = startEdit({ generatedInput: { ...BASIS, waypoints } });
    await edit.reverse();
    edit.take();
    searches = [[route("EDQPCB")]];
    await edit.draw();
    const evaluated = requests().filter(({ spliced_edge_ids }) => spliced_edge_ids);
    expect(evaluated).toHaveLength(1);
    expect(evaluated[0].waypoints).toEqual([...waypoints].reverse());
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

  it("変更した所を1つだけ取り消すと、その区間だけを元の道へつなぎ直して評価する", async () => {
    const edit = startEdit();
    await edit.draw();
    edit.take();
    act(() => edit.panel().onRestore(0));
    await edit.settled();
    expect(requests().at(-1)!.spliced_edge_ids).toEqual(LOOP.edge_ids);
    expect(edit.panel()).toMatchObject({ changed: false, edits: [], changeCount: 2 });
  });
});

describe("待ちと失敗", () => {
  it("生成が混み合って断られたら、間をおいて頼み直す", async () => {
    let refusals = 2;
    onBackend("POST", "/api/routes/generate", () =>
      refusals-- > 0
        ? Response.json({ detail: "混み合っています" }, { status: 429 })
        : Response.json({ job_id: "retried" }),
    );
    onBackend("GET", "/api/routes/generate/retried", () =>
      Response.json({
        status: "done",
        result: { routes: turned, conditions: makeGenerationConditions(), no_candidates_reason: null },
      }),
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true, advanceTimeDelta: 200 });
    const edit = startEdit();
    act(() => edit.panel().onReverse());
    await vi.waitFor(() => expect(refusals).toBe(1));
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    await vi.waitFor(() => expect(edit.panel().options).toHaveLength(2));
  });

  it("ほかの失敗は頼み直さずに理由を出し、今の形を残す", async () => {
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
