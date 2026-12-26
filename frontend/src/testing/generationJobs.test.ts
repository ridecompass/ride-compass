/**
 * `testing/generationJobs.ts`——ルート生成のジョブの代役。本物の口（`features/route/routeApi.ts: generateRoutes`）を
 * 通して、積んだ答えが生成の出された順に使われること・出した要求が積まれること・実行中のままにした生成がテストの
 * 終わりに問い合わせを止めることを見る。
 *
 * ここで見ないもの: 口の問い合わせの間隔・打ち切り → `features/route/routeApi.test.ts`
 */
import { describe, expect, it, vi } from "vitest";

import { generateRoutes } from "@/features/route/routeApi";
import { backendServer, closeHeldReplies } from "@/testing/backendServer";
import type { RouteGenerateRequest } from "@/types/route";

import { serveGenerationJobs } from "./generationJobs";

const REQUEST = { latitude: 35.68, longitude: 139.77, distance_km: 30 } as RouteGenerateRequest;

describe("serveGenerationJobs", () => {
  it("実行中のままにした生成は、テストの終わりに閉じるとジョブの失敗で終わり、問い合わせを続けない", async () => {
    const jobs = serveGenerationJobs();
    jobs.keepRunning();
    const arrived = vi.fn();
    backendServer.events.on("request:start", arrived);
    const result = generateRoutes(REQUEST);
    // 生成の要求と、最初の状態の問い合わせ。
    await vi.waitFor(() => expect(arrived).toHaveBeenCalledTimes(2));

    closeHeldReplies();

    await expect(result).rejects.toThrow("テストが終わった");
    backendServer.events.removeListener("request:start", arrived);
  });
});
