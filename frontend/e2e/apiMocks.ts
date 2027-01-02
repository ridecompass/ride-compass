import type { Page } from "@playwright/test";
import type { components } from "@/types/generated/api";
import { amedasObservationFixture, clientConfigFixture, doneJobFixture, gridPointHoursFixture } from "./mockResponses";
import { BASEMAP_STYLE_URL } from "@/components/BaseMap/basemapStyle";
import { accountStatus } from "@/testing/accountStatus";
import { TWO_COST_AXES } from "@/testing/costAxes";
import { WIDE_TIME_FRAMES } from "@/testing/timeFrames";
import regionTileConfig from "@/types/generated/region-tile-config.json";
import nextConfig from "../next.config";

// CIのE2Eスモークテストは「実バックエンド＋実外部API（
// OpenFreeMap・国土地理院）」には依存しない。APIコントラクトの正しさはCIのapi-contractジョブ
// （OpenAPIドリフト検知）が別途担保しており、E2Eはフロントの画面挙動（生成→表示、
// レイヤー切替）だけを決定的に検証する。バックエンドプロセスの起動・DB・APIキーが
// 不要になるぶん、CIが速く安定する。

/** モックを当てるbackendの宛先。試すアプリがビルドに焼き込んだ宛先（`NEXT_PUBLIC_API_URL`）と同じでないと、モックが当たらない。
 * CIは本番の宛先を焼き込んだ像の中身を試すので、その宛先を`E2E_API_BASE`で渡す。 */
export const API_BASE = process.env.E2E_API_BASE ?? "http://localhost:8000";

/** 基礎地図の配信元。画面はここから直にスタイル・タイル・スプライト・書体を読む。 */
export const BASEMAP_ORIGIN = new URL(BASEMAP_STYLE_URL).origin;

/** 色別標高図の配信元（国土地理院）。画面はここから直にタイルを読む。 */
const GSI_RELIEF_ORIGIN = new URL(regionTileConfig.gsi.relief.tile_url).origin;

/** 地点の検索（`GET /api/place-search`）に、いつも`candidates`を返させる。`openMapApp`・`openMobileApp`の`routes`へ渡す。 */
export function answerPlaceSearch(candidates: readonly components["schemas"]["PlaceCandidate"][]) {
  return (page: Page) => page.route("**/api/place-search*", (route) => route.fulfill({ json: { candidates } }));
}

/**
 * 自分の状態（`GET /api/me`）を、ログインして今の規約の版に同意した人として返す。地図の画面はこの人にだけ開き、ほかの人には
 * 最初の画面を出す（`src/features/account/AccountGate/AccountGate.tsx`）。本物の backend へ向けて開くとき（e2e-live・撮影）も、
 * この応答だけを差し替えて地図の画面まで進める。
 */
export async function signInAsConsented(page: Page): Promise<void> {
  await page.route("**/api/me", (route) => route.fulfill({ json: accountStatus({ google_client_id: null }) }));
}

/**
 * バックエンド・外部APIへの依存を断ち切るネットワークモックを登録する。
 * 各テストの冒頭（page.goto前）で呼ぶ。ここの応答はアプリを起動して画面を進めるための
 * 既定値であり、テストが判定する値を持たせない（.claude/rules/testing-e2e.md パターン4）。
 * テストが自分の値を返すときは、この後に同じURLへ`page.route`を登録する（後から登録した
 * ルートが先に当たる）。
 */
export async function installApiMocks(page: Page): Promise<void> {
  // 現在地を渡す。位置が取れない間は出発地が仮の地点のままで、生成が断られる。地点は候補の線の始点。
  await page.context().grantPermissions(["geolocation"]);
  await page.context().setGeolocation({ latitude: 35.7597, longitude: 139.7387 });

  // どのモックにも当たらないbackendへの要求は、ブラウザの外へ出さずに接続の拒否で返す（後から登録したルートが先に
  // 当たるので、最初に置いたこれは残りだけに当たる）。宛先が本番のbackendでも、要求は本番へ届かない。
  await page.route(`${API_BASE}/**`, (route) => route.abort("connectionrefused"));

  await page.route(`${API_BASE}/health`, (route) => route.fulfill({ json: { status: "ok" } }));
  await signInAsConsented(page);

  await page.route(`${API_BASE}/api/weather/amedas*`, (route) => route.fulfill({ json: amedasObservationFixture() }));
  // `*` は `/` を越えないので、`/api/weather/...` の口には当たらない。
  await page.route(`${API_BASE}/api/weather?*`, (route) => route.fulfill({ json: gridPointHoursFixture() }));
  await page.route(`${API_BASE}/api/weather/area-forecast?*`, (route) => route.fulfill({ json: { forecast: null } }));
  // 警告バッジ3種は「警告なし」の成功応答にする。応答しないと取得失敗の印がヘッダーに出る。
  const noWarnings: components["schemas"]["WeatherWarnings"] = { warnings: [], valid_area: null };
  const noWbgt: components["schemas"]["WbgtStatus"] = { reading: null, valid_area: null };
  const noFlood: components["schemas"]["FloodForecasts"] = { forecasts: [], valid_area: null };
  await page.route(`${API_BASE}/api/weather/warnings*`, (route) => route.fulfill({ json: noWarnings }));
  await page.route(`${API_BASE}/api/weather/wbgt*`, (route) => route.fulfill({ json: noWbgt }));
  await page.route(`${API_BASE}/api/weather/flood-forecast*`, (route) => route.fulfill({ json: noFlood }));
  // ルートを通る時刻の警報級の見込みも、通る区域が無い成功応答にする（選んだ候補があると取りに行く）。
  const noRouteTimeline: components["schemas"]["RouteWarningTimeline"] = { areas: [] };
  await page.route(`${API_BASE}/api/weather/route-warning-timeline`, (route) =>
    route.fulfill({ json: noRouteTimeline }),
  );

  // ルート生成はジョブで動く。POST（ジョブ投稿）は
  // 即座にjob_idを返し、GET .../generate/{job_id}（ポーリング）は1回目から
  // status="done"を返す（e2eはUI操作の疎通確認が目的で、待ち状態の遷移自体は
  // frontend/src/features/route/routeApi.test.tsが検証するためここでは再現しない）。
  await page.route(`${API_BASE}/api/routes/generate`, (route) =>
    route.fulfill({ status: 202, json: { job_id: "e2e-fake-job" } }),
  );
  await page.route(`${API_BASE}/api/routes/generate/*`, (route) => route.fulfill({ json: doneJobFixture() }));

  await page.route(`${API_BASE}/api/client-config*`, (route) => route.fulfill({ json: clientConfigFixture() }));
  // 費用の軸は登坂と振動の2本（`src/testing/costAxes.ts: TWO_COST_AXES`）。
  await page.route(`${API_BASE}/api/cost-axes*`, (route) => route.fulfill({ json: TWO_COST_AXES }));
  // 時刻で変わる値のコマ。路面タイルもレンズも、どの出発時刻も1つのコマで覆う。
  await page.route(`${API_BASE}/api/region/time-frames`, (route) => route.fulfill({ json: WIDE_TIME_FRAMES }));

  // 地点の行が、置いた位置の辺りを引く。辺り無し（境界の外）で答える。
  await page.route(`${API_BASE}/api/place-area*`, (route) => route.fulfill({ json: { area: null } }));

  // Next.jsのrewritesでbackendへ中継される経路（タイル・時刻一覧等）。モックしないと、E2Eの
  // サーバーの中継が接続拒否をログへ出し続ける。経路は next.config.ts の宣言から取り、中身無しで
  // 返す。応答に中身が要る経路は、この後で個別に上書きする（後から登録したルートが先に当たる）。
  for (const { source } of await rewriteRules()) {
    await page.route(`**${source.replace("/:path*", "/**")}`, (route) =>
      route.fulfill({ status: 204, body: Buffer.alloc(0) }),
    );
  }

  // 基礎地図の配信元（OpenFreeMap）への要求を、sources/layersの空の自己完結スタイルで応答する
  // （外部タイル・グリフ・スプライトへの追加リクエストが起きない。地図の見た目は検証対象外）。
  await page.route(`${BASEMAP_ORIGIN}/**`, (route) => route.fulfill({ json: { version: 8, sources: {}, layers: [] } }));
  // 色別標高図の配信元（国土地理院）への要求も外へ出さず、中身無しで返す（取り次ぐタイルの口と同じ扱い）。
  await page.route(`${GSI_RELIEF_ORIGIN}/**`, (route) => route.fulfill({ status: 204, body: Buffer.alloc(0) }));

  // 気象庁の時刻一覧は配列が要る。空の配列（取得できたが時刻が無い）で返す。
  await page.route(
    (url) => url.pathname.startsWith("/api/jma-tile/") && url.pathname.includes("/targetTimes"),
    (route) => route.fulfill({ json: [] }),
  );
}

async function rewriteRules(): Promise<{ source: string }[]> {
  const rules = (await nextConfig.rewrites?.()) ?? [];
  return Array.isArray(rules)
    ? rules
    : [...(rules.beforeFiles ?? []), ...(rules.afterFiles ?? []), ...(rules.fallback ?? [])];
}
