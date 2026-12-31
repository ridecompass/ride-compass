/**
 * ルート生成（`useRouteGeneration.ts`）——押した「生成」で、いまの条件からbackendへ要求を送り、実行中の進み方と、作り直している
 * 間の条件のずれ（候補がある間だけ）を返し、案内と生成の結果を消せる。
 *
 * ここで見ないもの:
 * - 結果の並べ方と知らせ方・目的地の補正 → `useRouteGeneration.result.test.ts`
 * - 条件を変えたことを「ルート生成」に添えること・「クリア」を押すこと → `app/page.test.tsx`・`app/page.mobile.test.tsx`
 * - 目的地が無い間は「ルート生成」を押せないこと → `app/page.mobile.test.tsx`
 * - 条件の既定と保存 → `useGenerationConditions.test.ts`、地点の置き方 → `usePointPlacement.test.ts`
 * - 前に作った条件と比べる細部（選んでいない出発時刻・キーの並びに依らない比較） → `generationRequest.test.ts`
 * - 要求の投げ方と見回り（ジョブの問い合わせ・打ち切り） → `routeApi.test.ts`
 * - 結果を一覧へ入れる・知らせを画面に出す → `useRouteResults.test.ts`・`app/page.test.tsx`
 *
 * 差し替えたもの: 生成のジョブと画面の設定の応答（網の層。`testing/routeGeneration.ts`）。条件は
 * 本物の`useGenerationConditions`を同じ描画で通して作る。
 */
import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { heldReplies, onBackend } from "@/testing/backendServer";
import {
  A,
  B,
  ORIGIN,
  PROPS,
  T1,
  placeDestination,
  renderGeneration,
  route,
  serveRouteGeneration,
  submit,
  used,
} from "@/testing/routeGeneration";
import { translate } from "@/i18n/config";
import { STANDARD_COST_PREFERENCE } from "@/lib/costPreference";

let backend: ReturnType<typeof serveRouteGeneration>;

beforeEach(() => {
  window.localStorage.clear();
  backend = serveRouteGeneration();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("送る要求", () => {
  it("距離の目標を決めていれば、いまの位置・入力した距離と候補数・走行条件・除外・選んだ道の避け方と、置いた経由地（置いた順）・目的地をそのまま送り、つまみと倍率は標準で送る", async () => {
    const rendered = renderGeneration();
    const { conditions } = rendered.result.current;
    act(() => conditions.setDistanceInput("42"));
    act(() => conditions.setDistanceTargeted(true));
    act(() => rendered.result.current.conditions.setMaxRoutesInput("3"));
    placeDestination(rendered, A);
    act(() => rendered.result.current.conditions.placePoint("waypoint", B, null, null));
    act(() => rendered.result.current.conditions.placePoint("waypoint", A, null, null));
    // 選んでいない行はbackendが今の行へ揃えるので、選んだ段をそのまま送る。
    const avoidance = { gravel: "exclude", "retired.row": "avoid" } as const;
    act(() => rendered.result.current.conditions.setRoadAvoidance(avoidance));
    backend.respond([route("r1")]);

    await submit(rendered);

    expect(backend.sentRequest()).toEqual({
      latitude: ORIGIN.latitude,
      longitude: ORIGIN.longitude,
      distance_km: 42,
      road_avoidance: avoidance,
      cost_preference: STANDARD_COST_PREFERENCE,
      max_routes: 3,
      assumed_speed_kmh: 20,
      start_time: T1.toISOString(),
      waypoints: [B, A],
      destination: A,
    });
  });

  it("目的地へ向かうとき距離の目標を外すと距離を送らず、置いていない経由地も載せない。周回は外したままでも距離を送り、目的地を載せない", async () => {
    const rendered = renderGeneration();
    act(() => rendered.result.current.conditions.setDistanceTargeted(false));
    placeDestination(rendered, A);
    backend.respond([route("r1")]);

    await submit(rendered);

    expect(backend.sentRequest()).not.toHaveProperty("distance_km");
    expect(backend.sentRequest()).not.toHaveProperty("waypoints");
    expect(backend.sentRequest()).toMatchObject({ destination: A });

    act(() => rendered.result.current.conditions.switchShape(true));
    backend.respond([route("r2")]);
    await submit(rendered);

    expect(backend.sentRequest()).toHaveProperty("distance_km");
    expect(backend.sentRequest()).not.toHaveProperty("destination");
  });

  it("作っている間に目的地を消して作れなくなったら、押し直しても要求を出さず、作っている生成も続ける", async () => {
    const rendered = renderGeneration();
    placeDestination(rendered, A);
    backend.jobs.keepRunning();
    act(() => {
      void rendered.result.current.generation.submit();
    });
    act(() => rendered.result.current.conditions.setDestination(null));
    expect(rendered.result.current.generation.blocked).toBe("noDestination");

    await submit(rendered);

    expect(backend.jobs.submitted).toHaveLength(1);
    expect(rendered.result.current.generation.running).toBe(true);
  });
});

describe("進み方", () => {
  it("実行中は押してからの経過を応答を待たずに1秒ごとに数え、順番待ちかを見分けられる。終わると実行中でなくなる", async () => {
    // 問い合わせの間隔と経過時間は時計で進める。
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] });
    const rendered = renderGeneration();
    const job = heldReplies();
    backend.jobs.answerWith(job.reply);
    const flush = () => act(() => vi.advanceTimersByTimeAsync(0));
    let done: Promise<void> = Promise.resolve();
    act(() => {
      done = rendered.result.current.generation.submit();
    });
    expect(rendered.result.current.generation.running).toBe(true);
    expect(rendered.result.current.generation.progressLabel).toBe(
      translate("route.generation.running", { seconds: "0" }),
    );

    // backendが終わるまで待って返さない間も、経過は進む。
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(rendered.result.current.generation.progressLabel).toBe(
      translate("route.generation.running", { seconds: "3" }),
    );

    await job.answer(0, Response.json({ status: "queued", showable_routes: null }));
    await flush();
    expect(rendered.result.current.generation.progressLabel).toBe(translate("route.generation.queued"));

    await job.answer(
      1,
      Response.json({
        status: "done",
        result: { routes: [route("r1")], conditions: used(), no_candidates_reason: null, notices: [], has_more: false },
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
      await done;
    });
    expect(rendered.result.current.generation.running).toBe(false);
    expect(rendered.result.current.generation.progressLabel).toBeUndefined();
  });
});

describe("途中の結果を見る", () => {
  it("一度頼んだら、結果が届くまで続けて頼めない。頼めなかった時は、また頼める", async () => {
    const rendered = renderGeneration();
    const job = heldReplies();
    backend.jobs.answerWith(job.reply);
    const finish = heldReplies();
    onBackend("POST", "/api/routes/generate/:job_id/finish", finish.reply);
    const generation = () => rendered.result.current.generation;
    act(() => void generation().submit());
    await waitFor(() => expect(generation().running).toBe(true));
    await job.answer(0, Response.json({ status: "running", showable_routes: 3 }));
    await waitFor(() => expect(generation().showResult).not.toBeNull());

    act(() => generation().showResult?.());
    expect(generation().showResult).toBeNull();
    await finish.answer(0, new Response(null, { status: 500 }));

    await waitFor(() => expect(generation().showResult).not.toBeNull());
  });
});

describe("条件のずれ", () => {
  it("作った後に条件を変えると、候補がある間だけずれていると返し、作り直すと消える", async () => {
    const rendered = renderGeneration();
    expect(rendered.result.current.generation.conditionsDirty).toBe(false);
    backend.respond([route("r1")]);
    await submit(rendered);
    expect(rendered.result.current.generation.conditionsDirty).toBe(false);

    act(() => rendered.result.current.conditions.setDistanceInput("50"));
    expect(rendered.result.current.generation.conditionsDirty).toBe(true);

    rendered.rerender({ ...PROPS, hasRoutes: false });
    expect(rendered.result.current.generation.conditionsDirty).toBe(false);

    rendered.rerender(PROPS);
    backend.respond([route("r1")]);
    await submit(rendered);
    expect(rendered.result.current.generation.conditionsDirty).toBe(false);
  });

  it("変えた条件で作り直している間は、変えた欄を返さない", async () => {
    const rendered = renderGeneration();
    backend.respond([route("r1")]);
    await submit(rendered);
    act(() => rendered.result.current.conditions.setDistanceInput("50"));
    backend.jobs.keepRunning();

    act(() => {
      void rendered.result.current.generation.submit();
    });

    expect(rendered.result.current.generation.running).toBe(true);
    expect(rendered.result.current.generation.conditionsDirty).toBe(false);
  });
});

describe("消す", () => {
  it("案内を消す。実行中は何もしない", async () => {
    const rendered = renderGeneration();
    backend.jobs.fail("リクエストに失敗しました");
    await submit(rendered);

    act(() => rendered.result.current.generation.clearNotice());
    expect(rendered.result.current.generation.outcome).toBeNull();

    backend.jobs.keepRunning();
    act(() => {
      void rendered.result.current.generation.submit();
    });
    act(() => rendered.result.current.generation.clearNotice());
    expect(rendered.result.current.generation.running).toBe(true);
  });

  it("生成の結果（作った条件・補正・案内）を消す", async () => {
    const rendered = renderGeneration();
    act(() =>
      rendered.result.current.conditions.setCostPreference({ ...STANDARD_COST_PREFERENCE, multipliers: { ascent: 2 } }),
    );
    act(() => rendered.result.current.conditions.setDestination(A));
    backend.respond([route("r1")], used({ corrected_destination: B }));
    await submit(rendered);
    backend.jobs.fail("リクエストに失敗しました");
    await submit(rendered);

    act(() => rendered.result.current.generation.clear());

    const { generation } = rendered.result.current;
    expect(generation.generatedInput).toBeNull();
    expect(generation.destinationCorrected).toBe(false);
    expect(generation.outcome).toBeNull();
  });
});
