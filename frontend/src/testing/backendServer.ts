// backendとの通信を網の層で差し替える足場（msw）。口（`services/*Api.ts`・`features/**/*Api.ts`）も、通信を包むフックも
// 本物を通し、`lib/apiClient.ts`が`fetch`へ出した要求にここで応える（.claude/rules/testing-frontend.md「確かめる高さ（frontend）」）。
// serverの起動・テストごとの応答の片付け・停止は`vitest.setup.ts`が受け持ち、応答の無い要求はテストを落とす。
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { expect, vi } from "vitest";

import { API_BASE_URL } from "@/lib/apiBaseUrl";
import { clientConfigResponse } from "@/testing/clientConfig";
import { TWO_COST_AXES } from "@/testing/costAxes";
import type { ClientConfigResponse, CostAxisCatalogResponse } from "@/types/route";
import type { TimeFrames } from "@/features/map/regionApi";
import { accountStatus } from "@/testing/accountStatus";
import { WIDE_TIME_FRAMES } from "@/testing/timeFrames";

// 地図の画面は開くと自分の状態を読み、ログインして同意した人にだけ地図を出す（`features/account/AccountGate/AccountGate.tsx`）。走行モードを
// 使うと、どのテストでも走り始めに画面の版を読み、案内を終えたときに走りを送る（`lib/rideTrack.ts`・`app/page.tsx` が `services/rideTrackApi.ts` を呼ぶ）。
// 地図の画面を開くテストや走りの記録を見ないテストでも出る要求なので、既定で応える（ログインして同意した人として。テストごとの
// 片付けでも残る）。応え方を見るテストは、自分で上書きする。
export const backendServer = setupServer(
  http.get("*/api/version", () => HttpResponse.json({ commit: null, started_at: "2026-11-16T00:00:00Z" })),
  http.get(`${API_BASE_URL}/api/me`, () => HttpResponse.json(accountStatus())),
  http.post(`${API_BASE_URL}/api/rides`, () => new HttpResponse(null, { status: 204 })),
);

export interface SentRequest {
  method: string;
  /** オリジンを除いたパス（backendのオリジンは環境変数で変わるため、テストは見ない）。 */
  path: string;
  query: Record<string, string>;
  /** JSONの本文。本文の無い要求は`undefined`。 */
  body: unknown;
}

type Method = "GET" | "POST" | "PUT" | "DELETE";

/** 応答を返す。網の失敗（応答が届かない）は`HttpResponse.error()`を返す。 */
type Reply = (request: SentRequest) => Response | Promise<Response>;

const HANDLER = { GET: http.get, POST: http.post, PUT: http.put, DELETE: http.delete } as const;

function answer(method: Method, url: string, reply: Reply): SentRequest[] {
  const sent: SentRequest[] = [];
  backendServer.use(
    HANDLER[method](url, async ({ request }) => {
      const requestUrl = new URL(request.url);
      const text = await request.text();
      const recorded: SentRequest = {
        method: request.method,
        path: requestUrl.pathname,
        query: Object.fromEntries(requestUrl.searchParams),
        body: text === "" ? undefined : JSON.parse(text),
      };
      sent.push(recorded);
      return reply(recorded);
    }),
  );
  return sent;
}

/**
 * backendの`path`（`/api/...`。`:name`でパスの一部を受ける）への`method`の要求に`reply`で応え、届いた要求を順に積む配列を返す。
 * 後から渡した応答が先に当たる。
 */
export function onBackend(method: Method, path: string, reply: Reply): SentRequest[] {
  return answer(method, `${API_BASE_URL}${path}`, reply);
}

/**
 * 同じオリジンの`path`（管理APIの口`/admin/api/...`・フロントのroute handler）への要求に応える。ほかは`onBackend`と同じ。
 * 口は相対パスで呼ぶので、相対パスを画面のオリジンへ解決するDOMの環境（既定のhappy-dom）のテストで使う。
 */
export function onSameOrigin(method: Method, path: string, reply: Reply): SentRequest[] {
  return answer(method, path, reply);
}

/**
 * どのオリジンの`url`（`*`で続きを受ける）へのどのメソッドの要求にも`reply`で応え、届いた要求の写しを順に積む配列を返す。
 * backend以外の外部（配信元・管理APIの口の先）への要求に使う。`reply`へは要求をそのまま渡す（ヘッダ・中断の合図も読める）。
 */
export function onUrl(url: string, reply: (request: Request) => Response | Promise<Response>): Request[] {
  const sent: Request[] = [];
  backendServer.use(
    http.all(url, ({ request }) => {
      sent.push(request.clone());
      return reply(request);
    }),
  );
  return sent;
}

/** gzip で縮めて送られた要求（`Content-Encoding: gzip`）の JSON の本文を戻して読む。 */
export function gunzippedJson(request: Request): Promise<unknown> {
  return new Response(request.body!.pipeThrough(new DecompressionStream("gzip"))).json();
}

/** 画面の設定の取得に`response`を返す（多くの画面が描くと同時に取る）。 */
export function serveClientConfig(response: ClientConfigResponse = clientConfigResponse()): void {
  onBackend("GET", "/api/client-config", () => Response.json(response));
}

/** 時刻で変わる値のコマの一覧（`GET /api/region/time-frames`）に`response`を返す。 */
export function serveTimeFrames(response: TimeFrames = WIDE_TIME_FRAMES): void {
  onBackend("GET", "/api/region/time-frames", () => Response.json(response));
}

/** 費用の軸の一覧の取得に`response`を返す。 */
export function serveCostAxisCatalog(response: CostAxisCatalogResponse = TWO_COST_AXES): void {
  onBackend("GET", "/api/cost-axes", () => Response.json(response));
}

/**
 * 費用の軸の一覧の取得に、テストの間は応えない（一覧が届かない間を見る）。テストの終わりには網の失敗でなく一覧で閉じる
 * （happy-dom の`fetch`は網の失敗を自分の console へ書き、`vitest.setup.ts`の警告の確かめに掛からないまま出力を汚す）。
 */
export function holdCostAxisCatalog(): void {
  onBackend("GET", "/api/cost-axes", heldReplies(() => Response.json(TWO_COST_AXES)).reply);
}

/** 届いた順に`responses`を返す（尽きたら最後のものを返し続ける）。 */
export function inTurn(...responses: Response[]): (request?: unknown) => Response {
  let next = 0;
  return () => responses[Math.min(next++, responses.length - 1)].clone();
}

/** まだ応えていない要求と、テストの終わりにそれを閉じる応答。`closeHeldReplies`が閉じる。 */
const unanswered = new Map<(response: Response) => void, () => Response>();

/**
 * 届いた要求に、テストが応えるまで応答を返さない。`reply`を`onBackend`・`onUrl`等へ渡し、`answer(番目, 応答)`で、届いた順の
 * その番目に応える（届くまで待つ）。応えなかった要求は、テストの終わりに`closeWith`（既定は網の失敗）で閉じる。
 */
export function heldReplies(closeWith: () => Response = () => HttpResponse.error()) {
  const pending: ((response: Response) => void)[] = [];
  return {
    reply: () =>
      new Promise<Response>((settle) => {
        pending.push(settle);
        unanswered.set(settle, closeWith);
      }),
    answer: async (index: number, response: Response) => {
      // 間をおいて出る要求（ルート生成の2回目からの問い合わせ。間隔は`features/route/routeApi.ts: POLL_INTERVAL_MS`）も
      // 待てる長さにする。
      await vi.waitFor(() => expect(pending.length).toBeGreaterThan(index), { timeout: 5000 });
      unanswered.delete(pending[index]);
      pending[index](response);
    },
    arrived: () => pending.length,
  };
}

/**
 * 応えていない要求を、それぞれの閉じる応答で閉じる（`vitest.setup.ts`がテストの終わりに呼ぶ）。開いたまま残すと、serverを
 * 止めたときにmswが本物の網へ流す。
 */
export function closeHeldReplies(): void {
  for (const [settle, closeWith] of unanswered) settle(closeWith());
  unanswered.clear();
}
