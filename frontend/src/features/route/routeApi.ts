import type {
  GenerationConditions,
  RouteCandidate,
  RouteGenerateJobStatusResponse,
  RouteGenerateRequest,
} from "@/types/route";
import { backendApi, getOptions, requestApi } from "@/lib/apiClient";
import { errorMessage } from "@/lib/apiError";
import { debugLog } from "@/lib/debugLog";
import { translate } from "@/i18n/config";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";

interface GenerateRoutesResult {
  routes: RouteCandidate[];
  conditions: GenerationConditions;
  /** routesが空のときに、backendが返した原因。 */
  noCandidatesReason?: string;
  /** 条件のとおりには出せなかったことの、backendの知らせの文。 */
  notices: string[];
}

/** ルート生成の進捗（待ちか実行中か）。 */
export interface GenerationProgress {
  status: "queued" | "running";
  /** 検索を切り上げれば見せられるルートの本数と、切り上げる口。まだそろっていなければnull。 */
  showable: { count: number; finish: () => Promise<unknown> } | null;
}

// 問い合わせを打ち始める間隔の下限。backendが待たずに返したとき（問い合わせの失敗・待つ上限を知らない版）に、
// これより詰めて打たない。
const POLL_INTERVAL_MS = 1500;
// 1回の問い合わせでbackendに、終わるか見せられる本数が変わるまで待たせる秒
// （docs/modules/frontend/route-settings-and-results.md「生成を待つ時間・投げる回数の根拠」）。
const JOB_WAIT_SECONDS = routeGenerateConfig.job_wait_seconds;

/** `ms`だけ待つ。やめたら（`signal`）待たずに戻る（ブラウザには`signal`で止められる待ちの標準が無い）。 */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** 生成のジョブの状態を1回取る。backendは、終わるか見せられる本数が`known`から変わるまで（`JOB_WAIT_SECONDS`まで）待って返す。やめたら
 * （`signal`）待つのをやめる。 */
async function pollGenerationJob(
  jobId: string,
  known: number | null,
  signal?: AbortSignal,
): Promise<RouteGenerateJobStatusResponse> {
  return requestApi(
    (init) =>
      backendApi.GET("/api/routes/generate/{job_id}", {
        params: {
          path: { job_id: jobId },
          query: { wait_seconds: JOB_WAIT_SECONDS, ...(known !== null && { showable_routes: known }) },
        },
        ...init,
        signal,
      }),
    getOptions({ category: "api:route", errorLabel: translate("route.generation.statusErrorLabel") }),
  );
}

/** backend に生成をやめたことを伝える（待ちから抜け、作っている途中なら止まって枠を返す）。結果を待たないので、届かなくても
 * 知らせない。 */
function cancelGenerationJob(jobId: string): void {
  requestApi(
    (init) => backendApi.DELETE("/api/routes/generate/{job_id}", { params: { path: { job_id: jobId } }, ...init }),
    getOptions({ category: "api:route", errorLabel: translate("route.generation.cancelErrorLabel") }),
  ).catch(() => undefined);
}

/** backend に、検索を切り上げて見つけたルートで終えるよう頼む。結果は状態の問い合わせで届く。 */
function finishGenerationJob(jobId: string): Promise<unknown> {
  return requestApi(
    (init) => backendApi.POST("/api/routes/generate/{job_id}/finish", { params: { path: { job_id: jobId } }, ...init }),
    getOptions({ category: "api:route", errorLabel: translate("route.generation.showResultErrorLabel") }),
  );
}

/** ルート生成はバックグラウンドジョブ化されている。`POST /api/routes/generate`は
 * 即座（数百ms）にjob_idを返すため、`GET /api/routes/generate/{job_id}`で
 * 完了を待つ（backendが、終わるか見せられる本数が変わるまで待って返すので、返ったらすぐ次を問い合わせる）。`onProgress`は
 * 待ち(queued)/実行中(running)の応答のたびに呼ばれる（呼び出し側のUI表示用、省略可）。`signal`でやめると、
 * 待つのをやめて`signal.reason`を投げ、backend にもやめたことを伝える。 */
export async function generateRoutes(
  request: RouteGenerateRequest,
  onProgress?: (progress: GenerationProgress) => void,
  signal?: AbortSignal,
): Promise<GenerateRoutesResult> {
  // 文言は失敗したことと次の手に留め、詳細はbackendのdetailに委ねる。
  const { job_id: jobId } = await requestApi(
    (init) => backendApi.POST("/api/routes/generate", { body: request, ...init }),
    {
      category: "api:route",
      messages: {
        failure: translate("route.generation.requestFailed"),
        parseFailure: translate("route.generation.parseFailed"),
      },
      requestMeta: { body: request },
    },
  );
  // 投稿は待ち切る（途中でやめると、作られたジョブのidが分からず、backend へやめたことを伝えられない）。
  if (signal?.aborted) cancelGenerationJob(jobId);
  // 終わったジョブは、あとで`signal`がやめても取り消さない。
  const finished = new AbortController();
  signal?.addEventListener("abort", () => cancelGenerationJob(jobId), { once: true, signal: finished.signal });
  let pollStartedAt = performance.now();
  let known: number | null = null;

  for (let pollCount = 0; ; pollCount += 1) {
    // 初回と、backendが待ってから返した後は、待たずに問い合わせる。
    if (pollCount > 0) await sleep(Math.max(0, POLL_INTERVAL_MS - (performance.now() - pollStartedAt)), signal);
    signal?.throwIfAborted();

    let status: RouteGenerateJobStatusResponse;
    pollStartedAt = performance.now();
    try {
      status = await pollGenerationJob(jobId, known, signal);
    } catch (error) {
      signal?.throwIfAborted();
      // 失敗は次の問い合わせで取り直す（まだ失敗が決まっていないのでwarn）。
      debugLog("api:route", "ポーリング失敗、リトライします", { jobId, error: errorMessage(error) }, "warn");
      continue;
    }

    if (status.status === "done" || status.status === "failed") finished.abort();
    if (status.status === "done") {
      const result = status.result;
      debugLog("api:route", `候補 ${result.routes.length}件`, { jobId });
      // 候補0件の原因を残す（サーバーのログを見に行かずに分かるように）。
      if (result.routes.length === 0 && result.no_candidates_reason) {
        debugLog("api:route", result.no_candidates_reason, { jobId }, "warn");
      }
      return {
        routes: result.routes,
        conditions: result.conditions,
        noCandidatesReason: result.no_candidates_reason ?? undefined,
        notices: result.notices,
      };
    }
    if (status.status === "failed") {
      throw new Error(status.error);
    }
    // 見せられる本数を知らない版の backend は、この欄を返さない。
    known = status.showable_routes ?? null;
    onProgress?.({
      status: status.status,
      showable: known === null ? null : { count: known, finish: () => finishGenerationJob(jobId) },
    });
  }
}
