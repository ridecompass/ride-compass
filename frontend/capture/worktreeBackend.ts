import type { APIResponse, Page, Route } from "@playwright/test";

// 撮影で本物の backend へ送る要求を、ページの代わりに取る。選んだパスの頭の要求は作業ツリーの backend（scripts/capture.mjs の --backend）へ向け、
// 回数の上限で断られた要求は待って取り直す。

export interface WorktreeBackend {
  /** 作業ツリーの backend（backend/scripts/serve_without_db.py）のオリジン。 */
  origin: string;
  /** --api の backend のオリジン。 */
  api: string;
  /** 作業ツリーの backend に返させるパスの頭（scripts/capture.mjs の --backend）。 */
  paths: string[];
}

function forWorktreeBackend(url: URL, { api, paths }: WorktreeBackend): boolean {
  return url.origin === new URL(api).origin && paths.some((head) => url.pathname.startsWith(head));
}

/** 回数の上限（429）で断られた要求を取り直すまでの間と、送る回数の上限。 */
const RATE_LIMITED_WAIT_MS = 10_000;
const RATE_LIMITED_TRIES = 12;
/** 1つの要求が取り直しで待つ長さの上限（ms）。 */
export const RATE_LIMITED_PATIENCE_MS = RATE_LIMITED_WAIT_MS * (RATE_LIMITED_TRIES - 1);

/** 要求を、選んだパスの頭に当たれば作業ツリーの backend へ、ほかは向け先のまま1回送った応答。 */
function send(page: Page, route: Route, worktreeBackend: WorktreeBackend | null): Promise<APIResponse> {
  const request = route.request();
  const url = new URL(request.url());
  // ブラウザは応答を待つ時間に上限を置かないので、ここも置かない。
  if (!worktreeBackend || !forWorktreeBackend(url, worktreeBackend)) return route.fetch({ timeout: 0 });
  // route.fetch は向け先のプロトコルを変えられない（本番の https から手元の http へ替えられない）ので、page.request で送る。
  return page.request.fetch(`${worktreeBackend.origin}${url.pathname}${url.search}`, {
    method: request.method(),
    headers: request.headers(),
    data: request.postDataBuffer() ?? undefined,
    timeout: 0,
  });
}

/**
 * 要求を送った応答。回数の上限（429）で断られたら、待って取り直す。MapLibre は失敗したタイルを取り直さず、失敗のあとで時刻の枠を
 * 替えると、そのタイルを読み込み中のまま残す（地図が読み終わらず、撮る前の待ちが切れる）。route.fetch の maxRetries は網の失敗だけを
 * 取り直し、応答の状態では取り直さないので、ここで数える。
 */
export async function upstream(
  page: Page,
  route: Route,
  worktreeBackend: WorktreeBackend | null,
): Promise<APIResponse> {
  for (let tries = 1; ; tries++) {
    const response = await send(page, route, worktreeBackend);
    if (response.status() !== 429 || tries >= RATE_LIMITED_TRIES) return response;
    await new Promise((resolve) => setTimeout(resolve, RATE_LIMITED_WAIT_MS));
  }
}

/**
 * ブラウザが本物の backend（`api` のオリジン）へ取りに行くものを、upstream で取って返す。脚本の routes・patch より先に登録する
 * （後から登録したルートが先に当たる）。
 */
export async function routeToBackend(page: Page, api: string, worktreeBackend: WorktreeBackend | null): Promise<void> {
  const origin = new URL(api).origin;
  await page.route(
    (url) => url.origin === origin,
    async (route) => {
      await route.fulfill({ response: await upstream(page, route, worktreeBackend) });
    },
  );
}
