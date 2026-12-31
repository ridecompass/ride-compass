// ルート生成のジョブ（`POST /api/routes/generate`・続きの`POST /api/routes/generate/{job_id}/more`と、そのジョブの状態の問い合わせ）の
// 網の層の代役。出された生成と続きに、出された順でジョブを割り当て、状態の問い合わせには、テストが積んだ答えを生成の出された順に1つずつ使って返す。やめた生成（`DELETE`）は受けて数える。
// 答えを積まずに出された生成は、代役が投げてテストを落とす（mswは投げた手引きを失敗として出す）。
import { heldReplies, onBackend, type SentRequest } from "@/testing/backendServer";
import type { GenerationConditions, RouteCandidate, RouteGenerateJobStatusResponse } from "@/types/route";

const GENERATE = "/api/routes/generate";
/** 受け付けで断る（続きの材料が消えた）印。 */
const EXPIRED = Symbol("expired");

/** 1つのジョブの状態の問い合わせに答えるもの。問い合わせのたびに呼ぶ。 */
type JobReply = () => Response | Promise<Response>;

export function serveGenerationJobs() {
  const replies: (JobReply | typeof EXPIRED)[] = [];
  const jobs = new Map<string, JobReply>();
  const accept = () => {
    const reply = replies.shift();
    if (!reply) throw new Error("生成の答えを積まずに生成が出された");
    if (reply === EXPIRED) return Response.json({ detail: "続きを探せない" }, { status: 410 });
    const jobId = `job-${jobs.size + 1}`;
    jobs.set(jobId, reply);
    return Response.json({ job_id: jobId });
  };
  const submitted: SentRequest[] = onBackend("POST", GENERATE, accept);
  const continued = onBackend("POST", `${GENERATE}/:jobId/more`, accept);
  onBackend("GET", `${GENERATE}/:jobId`, ({ path }) => jobs.get(path.split("/").at(-1) ?? "")!());
  const cancelled = onBackend("DELETE", `${GENERATE}/:jobId`, () => new Response(null, { status: 204 }));

  return {
    /** 出された生成の要求（ジョブを作る要求なので、送ったものを確かめてよい）。 */
    submitted,
    /** 続きを頼んだ要求（`path`が続けたジョブを指す）。 */
    continued,
    /** やめた生成の要求（backend へやめたことを伝えたか）。 */
    cancelled,
    /** 次の生成（か続き）は、最初の問い合わせで終わって`routes`を返す。`hasMore`なら、さらに続けて探せる。最後の引数は、続きで軽くなった候補と印の行き先。 */
    respond(
      routes: RouteCandidate[],
      conditions: GenerationConditions,
      noCandidatesReason?: string,
      notices: string[] = [],
      hasMore = false,
      { renewed = [], best = {} }: { renewed?: RouteCandidate[]; best?: Record<string, string> } = {},
    ) {
      const result = {
        routes,
        renewed,
        best,
        conditions,
        no_candidates_reason: noCandidatesReason ?? null,
        notices,
        has_more: hasMore,
      };
      replies.push(() => Response.json({ status: "done", result } satisfies RouteGenerateJobStatusResponse));
    },
    /** 次の続きは、続きの材料が消えていて、受け付けで断られる（410）。 */
    expire() {
      replies.push(EXPIRED);
    },
    /** 次の生成は、ジョブが`message`で失敗する。`sequelLost`なら、続きの材料がもう使えずに失敗する。 */
    fail(message: string, sequelLost = false) {
      replies.push(() =>
        Response.json({
          status: "failed",
          error: message,
          sequel_lost: sequelLost,
        } satisfies RouteGenerateJobStatusResponse),
      );
    },
    /**
     * 次の生成は、状態の問い合わせに答えないまま（実行中のまま）にする。テストの終わりにジョブの失敗で閉じる——網の失敗で
     * 閉じると、生成の口が問い合わせを続け、後のテストの応答か応答の無い要求に当たる。
     */
    keepRunning() {
      replies.push(
        heldReplies(() => Response.json({ status: "failed", error: "テストが終わった", sequel_lost: false })).reply,
      );
    },
    /** 次の生成の状態の問い合わせに`reply`で答える（待ち・実行中を挟むテスト用）。 */
    answerWith(reply: JobReply) {
      replies.push(reply);
    },
  };
}
