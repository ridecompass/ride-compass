/**
 * ルート生成（`useRouteGeneration.ts`）の結果——候補はbackendの並びのまま渡し、押した1回の
 * 結果の種類（候補・候補0件・失敗）を知らせて、直近の結果（件数・0件の理由・失敗）を返す。backendが目的地を補正したら
 * 置いた目的地を動かす。選んだ倍率はそのまま送る。
 *
 * ここで見ないもの:
 * - 送る要求・進み方・条件のずれ・消す → `useRouteGeneration.test.ts`
 * - 結果を一覧へ入れる・知らせを画面に出す → `useRouteResults.test.ts`・`app/page.test.tsx`
 *
 * 差し替えたもの: 生成のジョブの応答（網の層。`testing/routeGeneration.ts`）。条件は
 * 本物の`useGenerationConditions`を同じ描画で通して作る（呼び出し側と同じく、補正した目的地はそこへ書き戻る）。
 */
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { heldReplies, holdCostAxisCatalog } from "@/testing/backendServer";
import {
  A,
  B,
  placeDestination,
  renderGeneration,
  route,
  serveRouteGeneration,
  submit,
  used,
} from "@/testing/routeGeneration";
import type { Coordinates } from "@/types/route";
import { STANDARD_COST_PREFERENCE } from "@/lib/costPreference";

let backend: ReturnType<typeof serveRouteGeneration>;

beforeEach(() => {
  window.localStorage.clear();
  backend = serveRouteGeneration();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("生成の結果", () => {
  it("候補をbackendの並び（費用の順）のまま、生成に使った距離の目標と渡し、新しい結果として知らせる。案内・目的地の補正は出さない", async () => {
    const rendered = renderGeneration();
    backend.respond([route("slow", 3600), route("fast", 1800)], used({ distance_km: 25 }));

    await submit(rendered);

    expect(rendered.onGenerated).toHaveBeenCalledWith([route("slow", 3600), route("fast", 1800)], 25);
    expect(rendered.onOutcome).toHaveBeenCalledWith("fresh");
    expect(rendered.result.current.generation.outcome).toBeNull();
    expect(rendered.result.current.generation.destinationCorrected).toBe(false);
  });

  it("前の候補を残す候補0件では、backendが目的地を補正しても目的地のピンを前の候補を作った地点のまま動かさない", async () => {
    const rendered = renderGeneration();
    placeDestination(rendered, A);
    backend.respond([route("r1")], used({ destination: A }));
    await submit(rendered);
    backend.respond([], used({ destination: A, corrected_destination: B }));

    await submit(rendered);

    const { conditions, generation } = rendered.result.current;
    expect(conditions.destination).toEqual(A);
    expect(generation.generatedInput?.destination).toEqual(A);
    expect(generation.destinationCorrected).toBe(false);
  });

  it("backendが目的地を補正したら、置いた目的地を補正後の地点へ動かして知らせ、条件が変わったとは扱わない", async () => {
    const rendered = renderGeneration();
    placeDestination(rendered, A);
    backend.respond([route("r1")], used({ destination: A, corrected_destination: B }));

    await submit(rendered);

    const { conditions, generation } = rendered.result.current;
    expect(conditions.destination).toEqual(B);
    expect(generation.destinationCorrected).toBe(true);
    expect(generation.conditionsDirty).toBe(false);
    expect(generation.generatedInput?.destination).toEqual(B);
  });

  it("生成を待つ間に目的地を置き直したら、補正後の地点で置き直した目的地を上書きせず、条件が変わったと返す", async () => {
    const rendered = renderGeneration();
    placeDestination(rendered, A);
    const job = heldReplies();
    backend.jobs.answerWith(job.reply);
    let generating: Promise<void> = Promise.resolve();
    act(() => {
      generating = rendered.result.current.generation.submit();
    });

    const moved: Coordinates = { latitude: 35.72, longitude: 139.82 };
    act(() => rendered.result.current.conditions.setDestination(moved));
    await act(async () => {
      await job.answer(
        0,
        Response.json({
          status: "done",
          result: {
            routes: [route("r1")],
            conditions: used({ destination: A, corrected_destination: B }),
            no_candidates_reason: null,
          },
        }),
      );
      await generating;
    });

    const { conditions, generation } = rendered.result.current;
    expect(conditions.destination).toEqual(moved);
    expect(generation.generatedInput?.destination).toEqual(B);
    expect(generation.conditionsDirty).toBe(true);
  });

  it("選んだつまみと倍率を、費用の軸の一覧が届いていなくても、そのまま送る", async () => {
    holdCostAxisCatalog();
    const rendered = renderGeneration();
    act(() =>
      rendered.result.current.conditions.setCostPreference({
        ...STANDARD_COST_PREFERENCE,
        strength: 1.5,
        multipliers: { ascent: 2 },
      }),
    );
    backend.respond([route("r1")]);
    await submit(rendered);
    expect(backend.sentRequest()).toMatchObject({
      cost_preference: { ...STANDARD_COST_PREFERENCE, strength: 1.5, multipliers: { ascent: 2 } },
    });
  });
});
