/**
 * `features/route/useRouteEdit.ts`——ルート編集の入口。変え方（道指定・逆回り）を選ぶ → 候補が並ぶ → 選んで変更する → 確定する、と
 * 取り消し・待ち・失敗を、返す値と送った要求で確かめる。値そのものでなく、操作の前と後・候補どうしで成り立つ条件で見る。
 *
 * ここで見ないもの:
 * - 道の選び直しと、変えた所・見比べる範囲の決め方 → backend の `tests/test_route_editing_behavior.py`
 * - 候補を選んで見せること・確定した道を候補に加えること・画面の操作と地図の描き方 → `app/page.routeEdit.test.tsx`
 *
 * 差し替えたもの: 生成のジョブの応答（網の層）。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { GenerationInput } from "@/features/route/generationRequest";
import { STANDARD_COST_PREFERENCE } from "@/lib/costPreference";
import { kmsAtPoint, routeTrack } from "@/lib/routeDistance";
import { heldReplies, onBackend, serveClientConfig, serveCostAxisCatalog } from "@/testing/backendServer";
import { makeGenerationConditions, makeRouteCandidate, routeThrough, type Places } from "@/testing/routeFixtures";
import type { RoadSpan, RouteCandidate, RouteChange, RouteGenerateRequest } from "@/types/route";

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
const kmOf = (candidate: RouteCandidate) => candidate.point_distances_m.at(-1)! / 1000;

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
let answers: Record<Exclude<RouteChange["kind"], "keep">, RouteCandidate[]>;
let submitted: { body: unknown }[];

/** 道指定の1番目の候補の難所。変えた所の外と中に1つずつ。 */
const SPOT = { kind: "slip", dismount: null, name: "砂利", scattered: false, axis_id: null } as const;
const OUTSIDE_SPOT = { ...SPOT, start_km: 0, end_km: 1 };
const INSIDE_SPOT = { ...SPOT, start_km: 3, end_km: 4 };

beforeEach(() => {
  serveClientConfig();
  serveCostAxisCatalog();
  const hard_spots = [OUTSIDE_SPOT, INSIDE_SPOT];
  answers = {
    section: [edited("ABCPQDEFGA", NORTH, { hard_spots }), edited("ABCRSDEFGA", NORTH)],
    reverse: [edited("AGFEDCBA", [{ before: [7, 0], after: [0, 7] }])],
    restore: [edited("ABCDEFGA", [])],
  };
  const jobs = new Map<string, RouteCandidate[]>();
  submitted = onBackend("POST", "/api/routes/generate", ({ body }) => {
    const id = `job-${jobs.size}`;
    jobs.set(id, answers[(body as RouteGenerateRequest).edit!.change.kind as keyof typeof answers]);
    return Response.json({ job_id: id });
  });
  onBackend("GET", "/api/routes/generate/:id", ({ path }) => {
    const routes = jobs.get(path.split("/").at(-1)!)!;
    const no_candidates_reason = routes.length > 0 ? null : "別の道がありません";
    return Response.json({
      status: "done",
      result: { routes, conditions: makeGenerationConditions(), no_candidates_reason, notices: [], has_more: false },
    });
  });
});

const requests = () => submitted.map(({ body }) => body as RouteGenerateRequest);

type Props = Pick<Parameters<typeof useRouteEdit>[0], "routes" | "generatedInput">;
const PROPS: Props = { routes: [LOOP], generatedInput: BASIS };

function startEdit(props: Partial<Props> = {}) {
  const onApplied = vi.fn();
  const onShowPath = vi.fn();
  const rendered = renderHook(
    (p: Props) => {
      const edit = useRouteEdit({ ...p, onApplied, onShowPath, onStart: () => {} });
      return { ...edit, look: useRouteEditLook(edit.panel) };
    },
    {
      initialProps: { ...PROPS, ...props },
    },
  );
  act(() => rendered.result.current.start("loop"));
  const view = () => rendered.result.current;
  const panel = () => view().panel!;
  const place = (role: "origin" | "destination", name: string) => {
    act(() => panel().onStep(role));
    act(() => view().onRoutePress("loop", at(name)));
  };
  /** C から D までの間に、線を1本描く。 */
  const mark = () => {
    place("origin", "C");
    place("destination", "D");
    act(() => view().draw.onDrawn(BAND));
  };
  const settled = () => waitFor(() => expect(panel().busy).toBeNull());
  return {
    ...rendered,
    onApplied,
    onShowPath,
    view,
    panel,
    settled,
    place,
    mark,
    /** 範囲を置き、線を描いて、候補が並ぶか、無いと分かるまで待つ。 */
    async draw() {
      mark();
      act(() => panel().onSearch());
      await settled();
    },
    async reverse() {
      act(() => panel().onReverse());
      await settled();
    },
    take: () => act(() => panel().onTake()),
    undo: () => act(() => panel().onUndo()),
    /** 今の形（見せている道・向き・変えた回数）。 */
    shape: () => ({
      road: view().shownRoute!.edge_ids,
      reversed: panel().reversed,
      changeCount: panel().changeCount,
      changed: panel().changed,
    }),
  };
}

describe("道指定", () => {
  it("範囲と描いた線と今のルートを1回だけ頼み、今の道と返った候補を並べる。どの候補も比べる範囲の外は今の道と同じで、範囲の値の差はルート全体の差と同じ", async () => {
    const edit = startEdit();
    await edit.draw();
    expect(requests().map((request) => request.edit)).toEqual([
      {
        edge_ids: LOOP.edge_ids,
        base_edge_ids: LOOP.edge_ids,
        change: {
          kind: "section",
          start_km: 2,
          stop_km: 3,
          waypoints: [],
          bands: [{ kind: "ride_band", path: BAND.path, width_m: BAND.widthM }],
        },
      },
    ]);
    const options = edit.panel().options!;
    const [now, ...found] = options;
    expect(options.map(({ shape }) => shape.current.edge_ids)).toEqual(
      [LOOP, ...answers.section].map(({ edge_ids }) => edge_ids),
    );
    const outside = ({ range: { route, loKm, hiKm } }: typeof now) => [
      route.node_ids.slice(0, loKm + 1),
      route.node_ids.slice(hiKm),
    ];
    for (const option of found) {
      expect(outside(option)).toEqual(outside(now));
      expect(option.section.distance_km - now.section.distance_km).toBe(kmOf(option.shape.current) - kmOf(LOOP));
    }
    expect(edit.panel().chosen).toBe(found[0]);
    expect(edit.panel().spots).toEqual([INSIDE_SPOT]);
  });

  it("始点・終点・描くの順に、置くと次の操作へ進む。置いた順によらず走る順になり、引いて動かしても選んでいる操作は変わらない", () => {
    const edit = startEdit();
    const press = (name: string) => act(() => edit.view().onRoutePress("loop", at(name)));
    const pins = () => edit.view().pins.map(({ role, at }) => [role, at]);
    const hint = () => edit.view().hints.at(0);
    expect(hint()?.role).toBe("origin");
    expect(edit.panel()).toMatchObject({
      step: "origin",
      steps: [{ disabled: false }, { disabled: true }, { disabled: true }],
    });
    press("D");
    expect(edit.panel()).toMatchObject({
      step: "destination",
      steps: [
        { disabled: false, done: true },
        { disabled: false, done: false },
        { disabled: true, done: false },
      ],
    });
    // 終点を置く所の例は、置いた始点より先に出る。
    expect(hint()?.role).toBe("destination");
    expect(kmsAtPoint(routeTrack(LOOP.segments), pointOf([...hint()!.at]))[0]).toBeGreaterThan(3);
    press("B");
    expect(edit.panel()).toMatchObject({ step: "draw", range: { loKm: 1, hiKm: 3 } });
    expect(hint()).toBeUndefined();
    expect(pins()).toEqual([
      ["origin", PLACES.B],
      ["destination", PLACES.D],
    ]);
    // 描く間にルートを押しても、旗は動かない。
    press("C");
    expect(edit.panel().range).toMatchObject({ loKm: 1, hiKm: 3 });
    act(() => edit.panel().onStep("origin"));
    act(() => edit.view().pins[1].onMove(at("C")));
    expect(edit.panel()).toMatchObject({ step: "origin", range: { loKm: 1, hiKm: 2 } });
  });

  it.each([
    { origin: "B", destination: "C", range: { loKm: 1, hiKm: 2 } },
    { origin: "C", destination: "B", range: { loKm: 4, hiKm: 5 } },
    { origin: "D", destination: "A", range: { loKm: 3, hiKm: 6 } },
  ])(
    "同じ道を行きと帰りに通るとき、$origin から $destination へ走る側が範囲になる",
    ({ origin, destination, range }) => {
      const edit = startEdit({ routes: [route("ABCDCBA", { id: "loop" })] });
      edit.place("origin", origin);
      edit.place("destination", destination);
      expect(edit.panel().range).toMatchObject(range);
    },
  );

  it("候補が無ければ、理由と置いた範囲と線を残し、置いたものを直すと理由が消えて探し直せる。「1つ戻す」は、線・経由地・始点・終点のどれを直したあとも、直前の1つだけを戻す", async () => {
    answers.section = [];
    const edit = startEdit();
    await edit.draw();
    expect(edit.panel()).toMatchObject({ options: null, error: "別の道がありません", step: "draw" });
    expect(edit.view().draw).toMatchObject({ drawing: true, bands: [BAND], refused: true });

    act(() => edit.view().draw.onReverse(0));
    expect(edit.view().draw.refused).toBe(false);
    act(() => edit.view().draw.onDrawn(BAND));
    act(() => edit.panel().onSearch());
    await edit.settled();
    const { bands } = requests().at(-1)!.edit!.change as { bands: { path: unknown[] }[] };
    expect(bands.map(({ path }) => path)).toEqual([[...BAND.path].reverse(), BAND.path]);

    const { onAdd, onMove, onRemove } = edit.view().draw.edit.waypoints;
    const changes = [
      () => onAdd(at("P")),
      () => onAdd(at("S")),
      () => onMove(0, at("Q")),
      () => onRemove(1),
      () => edit.view().draw.onRemove(0),
      () => edit.view().pins[1].onMove(at("E")),
    ];
    const placed = () => {
      const { draw, pins } = edit.view();
      return { bands: draw.bands, waypoints: draw.edit.waypoints.places, ends: pins.map(({ at }) => at) };
    };
    const history = changes.map((change) => {
      const before = placed();
      act(change);
      expect(placed()).not.toEqual(before);
      return before;
    });
    expect(edit.view().draw.edit.waypoints.places).toEqual([at("Q")]);
    for (const before of history.reverse()) {
      edit.undo();
      expect(placed()).toEqual(before);
    }
    while (edit.panel().canUndo) edit.undo();
    expect(placed()).toEqual({ bands: [], waypoints: [], ends: [] });
  });

  it("探すのが道の有無と関係なく失敗したら、理由は出すが、描いた線を道が無いとは見せない", async () => {
    onBackend("GET", "/api/routes/generate/:id", () =>
      Response.json({ status: "failed", error: "混んでいます", sequel_lost: false }),
    );
    const edit = startEdit();
    await edit.draw();
    expect(edit.panel()).toMatchObject({ options: null, error: "混んでいます" });
    expect(edit.view().draw.refused).toBe(false);
  });

  it("範囲の中に何も置かなくても探せる。候補が並ぶ間も旗は範囲の端に残り、段を押しても旗を引いても、置いた範囲から直せる。経由地は置いた順に頼む", async () => {
    const edit = startEdit();
    edit.place("origin", "C");
    edit.place("destination", "D");
    act(() => edit.panel().onSearch());
    await edit.settled();
    expect(edit.panel()).toMatchObject({ step: null, steps: [{ done: true }, { done: true }, { done: true }] });
    expect(edit.view().pins.map(({ at }) => at)).toEqual([PLACES.C, PLACES.D]);
    act(() => edit.panel().onStep("draw"));
    expect(edit.panel()).toMatchObject({ options: null, step: "draw", range: { loKm: 2, hiKm: 3 } });
    for (const name of ["Q", "P"]) act(() => edit.view().draw.edit.waypoints.onAdd(at(name)));
    act(() => edit.panel().onSearch());
    await edit.settled();
    expect(requests().map(({ edit }) => edit!.change)).toMatchObject([
      { start_km: 2, stop_km: 3, waypoints: [], bands: [] },
      { start_km: 2, stop_km: 3, waypoints: [at("Q"), at("P")], bands: [] },
    ]);
    act(() => edit.view().pins[1].onMove(at("E")));
    expect(edit.panel()).toMatchObject({ options: null, step: "draw", range: { loKm: 2, hiKm: 4 } });
  });

  it("変えた所に長さが無くても、そこに札を置いて囲める", async () => {
    answers.section = [edited("ABCDEFGA", [{ before: [1, 3], after: [1, 1] }])];
    const edit = startEdit();
    await edit.draw();
    edit.take();
    act(() => edit.panel().onFocus(0));
    const { tags, ringed } = edit.view().look!;
    const [longitudes, [tag]] = [ringed[0], [tags[0].at]].map((points) => points.map(([longitude]) => longitude));
    expect(Math.min(...longitudes)).toBeLessThan(tag);
    expect(Math.max(...longitudes)).toBeGreaterThan(tag);
  });

  it("板で選んだ難所は、離れていてもまとめて囲み、全部を地図に入れるよう頼む。もう一度選ぶと外れ、候補を探すときも外れる", async () => {
    const hard_spots = [OUTSIDE_SPOT, INSIDE_SPOT];
    const edit = startEdit({ routes: [route("ABCDEFGA", { id: "loop", hard_spots })] });
    const point = (indexes: number[]) => act(() => edit.panel().onPoint(indexes));
    const { ringed } = (point([0, 1]), edit.view().look!);
    expect(ringed.map((line) => [line.at(0), line.at(-1)])).toEqual([
      [PLACES.A, PLACES.B],
      [PLACES.D, PLACES.E],
    ]);
    expect(edit.onShowPath).toHaveBeenCalledExactlyOnceWith(ringed.flat());
    point([0, 1]);
    expect(edit.view().look!.ringed).toEqual([]);
    expect(edit.onShowPath).toHaveBeenCalledOnce();

    edit.mark();
    point([1]);
    act(() => edit.panel().onSearch());
    await edit.settled();
    expect(edit.view().look!.ringed).toEqual([]);
  });

  it("既にある候補と同じ道にして確定すると、その候補を渡す", async () => {
    const same = route("ABCPQDEFGA", { id: "same" });
    const edit = startEdit({ routes: [LOOP, same] });
    await edit.draw();
    edit.take();
    act(() => edit.panel().onApply());
    expect(edit.onApplied).toHaveBeenCalledWith(same, null);
  });

  it("編集の途中で元の候補が軽いルートに差し替わっても、始めた時のルートを元にし続ける", async () => {
    const edit = startEdit({ routes: [LOOP] });
    edit.rerender({ ...PROPS, routes: [route("ABPQFGA", { id: LOOP.id })] });
    expect(edit.view().editingRoute).toEqual(LOOP);
    await edit.draw();
    edit.take();
    act(() => edit.panel().onApply());
    expect(edit.onApplied).toHaveBeenCalledWith(expect.anything(), LOOP);
  });
});

it.each([true, false])(
  "目標距離は、編集を始めたルートが1kmあたりで並んでいたときだけ送る（1kmあたり: %s）",
  async (perKm) => {
    const loop = { ...LOOP, order: { per_km: perKm, seconds: 1 } };
    const edit = startEdit({ routes: [loop] });
    await edit.reverse();
    edit.take();
    await edit.draw();
    expect(requests().map((request) => request.distance_km)).toEqual(perKm ? [10, 10] : [undefined, undefined]);
  },
);

describe("逆回り", () => {
  it("今のルートを終わりから始まりへたどる線で頼み、ルート全体が変わる候補を1つ並べて全体を見せる。もう一度押すと、頼み直さずに変える前の形へ戻す", async () => {
    const edit = startEdit();
    const before = edit.shape();
    await edit.reverse();
    const { change } = requests()[0].edit!;
    expect(change).toMatchObject({ kind: "reverse", band: { path: LOOP.geometry.coordinates.map(pointOf).reverse() } });
    const [, option, ...rest] = edit.panel().options!;
    const { current } = option.shape;
    expect(rest).toEqual([]);
    expect(option).toMatchObject({ whole: true, range: { loKm: 0, hiKm: kmOf(current) } });
    expect(edit.onShowPath).toHaveBeenCalledWith(current.geometry.coordinates);
    edit.take();
    // 全部の道が変わるので、変更した所は並べない。
    expect(edit.panel()).toMatchObject({ reversed: true, edits: [] });

    await edit.reverse();
    expect(requests()).toHaveLength(1);
    expect(edit.shape()).toMatchObject({ road: before.road, reversed: false, changed: false });
  });

  it("目的地までのルートでは押せない", () => {
    expect(startEdit({ generatedInput: { ...BASIS, destination: at("E") } }).panel().canReverse).toBe(false);
  });
});

describe("戻す", () => {
  it("どの順に変えても、「1つ戻す」は直前の形へ、「全部戻す」は始めの形へ戻す。頼むのはいつも今の道で、経由地は回る向きの順、比べる元は同じ向きの始めの道", async () => {
    const waypoints = [at("B"), at("F")];
    const edit = startEdit({ generatedInput: { ...BASIS, waypoints } });
    const shapes = [edit.shape()];
    expect(edit.panel().canUndo).toBe(false);
    for (const change of ["draw", "draw", "reverse", "draw"] as const) {
      const before = shapes.at(-1)!;
      await edit[change]();
      expect(edit.panel()).toMatchObject({ canUndo: true, changeCount: before.changeCount });
      // 候補が並ぶ間の地図の札は、候補の名前と難所だけ（全体が変わる候補には名前の札を置かない）。
      const { options, spots } = edit.panel();
      expect(edit.view().look!.tags).toHaveLength((options![0].whole ? 0 : options!.length) + spots.length);
      edit.undo();
      expect(edit.panel().options).toBeNull();
      expect(edit.view().draw.bands).toHaveLength(change === "draw" ? 1 : 0);
      expect(edit.shape()).toEqual(before);

      await edit[change]();
      edit.take();
      const { edit: sent, waypoints: passed } = requests().at(-1)!;
      const backwards = edit.panel().reversed;
      expect(sent!.edge_ids).toEqual(before.road);
      expect(passed).toEqual(backwards ? [...waypoints].reverse() : waypoints);
      expect(sent!.base_edge_ids).toEqual((before.reversed ? answers.reverse[0] : LOOP).edge_ids);
      expect(edit.panel().changeCount).toBe(shapes.length);
      expect(edit.view().hints).toEqual([]);
      shapes.push(edit.shape());
    }
    for (const before of shapes.slice(1, -1).reverse()) {
      edit.undo();
      expect(edit.shape()).toEqual(before);
    }
    act(() => edit.panel().onReset());
    expect(edit.shape()).toEqual(shapes[0]);
    expect(edit.view().hints).toHaveLength(1);
  });

  it("変更した所を1つだけ取り消すと、その番号の取り消しを頼み、返ったルートに替える", async () => {
    const edit = startEdit();
    await edit.draw();
    edit.take();
    act(() => edit.panel().onRestore(0));
    await edit.settled();
    expect(requests().at(-1)!.edit!.change).toEqual({ kind: "restore", index: 0 });
    expect(edit.shape()).toMatchObject({ road: answers.restore[0].edge_ids, changed: false });
  });
});

it("待つ間に、戻す・線を直す・編集を始め直すと、頼みを取り消して結果を当てない", async () => {
  const held = heldReplies(() => Response.json({ status: "failed", error: "テストが終わった", sequel_lost: false }));
  onBackend("GET", "/api/routes/generate/:id", () => held.reply());
  const cancelled = onBackend("DELETE", "/api/routes/generate/:id", () => new Response(null, { status: 204 }));
  const edit = startEdit();
  const restart = () => {
    edit.panel().onCancel();
    edit.view().start("loop");
  };
  const stops = [() => edit.panel().onUndo(), () => edit.view().draw.onReverse(0), restart];
  for (const [i, stop] of stops.entries()) {
    edit.mark();
    act(() => edit.panel().onSearch());
    await waitFor(() => expect(submitted).toHaveLength(i + 1));
    act(stop);
    await waitFor(() => expect(cancelled).toHaveLength(i + 1));
    expect(edit.panel()).toMatchObject({ busy: null, options: null, error: null });
  }
});

it("候補を作り直すと、編集が終わる", () => {
  const edit = startEdit();
  expect(edit.view().editingRoute).toBe(LOOP);
  edit.rerender({ ...PROPS, generatedInput: { ...BASIS } });
  expect(edit.view().editingRoute).toBeNull();
});
