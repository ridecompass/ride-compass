// @vitest-environment node
/**
 * `lib/apiClient.ts`——backendを呼ぶ全呼び出しが共有する骨格。成功した応答の本体を返し、失敗は利用者へ出せる
 * 日本語の文言の`Error`で投げ、経過をデバッグの記録へ残す。
 *
 * 網は`testing/backendServer.ts`の手引きで作る（応答・通信の失敗）。記録は本物の`lib/debugLog.ts`へ届いたものを読む
 * （記録はデバッグの画面に出る、この骨格の出力）。
 *
 * ここで見ないもの:
 * - `detail`の中身を文言にする規則（入力検証の失敗の配列等） → `lib/apiError.test.ts`
 * - 呼び出し口ごとの叩く先（backendのオリジン・管理APIの同一オリジンの口）と文言の主語 → 呼び出す側
 *   （`services/*Api.test.ts`等）
 * - デバッグモードがオフのとき記録しないこと → `lib/debugLog.test.ts`
 */
import { translate } from "@/i18n/config";
import { HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { adminApiClient, backendApi, fetchJson, getOptions, requestApi } from "@/lib/apiClient";
import { clearDebugLog, getDebugLogEntries, setDebugEnabled } from "@/lib/debugLog";
import { onBackend, onUrl } from "@/testing/backendServer";

const URL_A = "https://example.test/feed.json";
const OPTIONS = { category: "api:a", errorLabel: "資料A" };

beforeEach(() => {
  setDebugEnabled(true);
  clearDebugLog();
  vi.spyOn(console, "debug").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

function logged() {
  return getDebugLogEntries().map(({ category, message, detail, level }) => ({ category, message, detail, level }));
}

function rejection(promise: Promise<unknown>): Promise<Error> {
  return promise.then(
    () => {
      throw new Error("成功してしまった");
    },
    (error: Error) => error,
  );
}

// 落ちることは型検査（`npm run typecheck`）が`@ts-expect-error`の行で見る（型が緩むと、使われない印として落ちる）。
describe("呼び出し口の型はbackendの契約から決まる", () => {
  it("宣言に無いパス・必須の問い合わせの項目の欠け・管理APIの口の接頭辞の付け過ぎは型検査で落ちる", () => {
    const neverCalled = () => {
      // @ts-expect-error backendの宣言に無いパス。
      void backendApi.GET("/api/no-such-endpoint");
      // @ts-expect-error 必須の問い合わせの項目（longitude）が欠けている。
      void backendApi.GET("/api/weather/amedas", { params: { query: { latitude: 35 } } });
      // @ts-expect-error 管理APIの口はbackendのパスの`/api/admin`より後で呼ぶ。
      void adminApiClient.GET("/api/admin/db-status");
    };
    expect(neverCalled).toBeTypeOf("function");
  });
});

describe("成功", () => {
  it("応答の本体を返し、開始と成功を記録する（開始には呼び出し側の情報を、成功には要求のidを添える）", async () => {
    onUrl(URL_A, () => Response.json({ value: 1 }, { headers: { "x-request-id": "req-1" } }));

    const data = await fetchJson<{ value: number }>(URL_A, { ...OPTIONS, requestMeta: { region: "r1" } });

    expect(data).toEqual({ value: 1 });
    expect(logged()).toEqual([
      {
        category: "api:a",
        message: "リクエスト開始",
        detail: { method: "GET", url: URL_A, region: "r1" },
        level: "info",
      },
      {
        category: "api:a",
        message: "成功",
        detail: { url: URL_A, durationMs: expect.any(Number), requestId: "req-1" },
        level: "info",
      },
    ]);
  });

  it("成功の記録へ、応答から呼び出し側が数えた情報を足す", async () => {
    onBackend("GET", "/api/cost-axes", () => Response.json({ axes: [{}, {}, {}] }));

    await requestApi((init) => backendApi.GET("/api/cost-axes", init), {
      category: "api:a",
      messages: { failure: "失敗", parseFailure: "解析の失敗" },
      successMeta: (data) => ({ count: data.axes.length }),
    });

    expect(logged().at(-1)?.detail).toMatchObject({ count: 3 });
  });
});

describe("HTTPの失敗", () => {
  it("backendが`detail`を返せば、それを文言にし、状態と本文と要求のidを記録する", async () => {
    onUrl(URL_A, () =>
      Response.json({ detail: "経路が見つかりません" }, { status: 404, headers: { "x-request-id": "req-1" } }),
    );

    const error = await rejection(fetchJson(URL_A, OPTIONS));

    expect(error.message).toBe("経路が見つかりません");
    expect(logged().at(-1)).toEqual({
      category: "api:a",
      message: "失敗 (HTTP 404)",
      detail: {
        url: URL_A,
        durationMs: expect.any(Number),
        requestId: "req-1",
        errorBody: { detail: "経路が見つかりません" },
      },
      level: "error",
    });
  });

  it.each([
    ["`detail`の無いJSON", () => Response.json({ message: "busy" }, { status: 503 })],
    ["JSONでない本文", () => new Response("Service Unavailable", { status: 503 })],
  ])("%sなら、呼び出し側の文言に状態を添える", async (_scene, response) => {
    onUrl(URL_A, response);

    const error = await rejection(fetchJson(URL_A, OPTIONS));

    expect(error.message).toBe(
      translate("common.api.httpFailure", {
        message: translate("common.api.getFailure", { label: "資料A" }),
        status: "503",
      }),
    );
  });
});

describe("応答が届く前の失敗", () => {
  it("通信の失敗は、呼び出し側の文言に（通信エラー）を添え、ランタイムの英語の文言と失敗の手掛かり（`cause`）は原因と記録にだけ残す", async () => {
    onUrl(URL_A, () => HttpResponse.error());

    const error = await rejection(fetchJson(URL_A, OPTIONS));

    expect(error.message).toBe(
      translate("common.api.transportFailure", { message: translate("common.api.getFailure", { label: "資料A" }) }),
    );
    expect(String(error.cause)).toBe("TypeError: fetch failed");
    expect(logged().at(-1)).toEqual({
      category: "api:a",
      message: "失敗 (通信エラー)",
      detail: {
        url: URL_A,
        durationMs: expect.any(Number),
        error: "TypeError: fetch failed",
        cause: expect.any(String),
      },
      level: "error",
    });
  });
});

describe("やめた要求", () => {
  it("呼び出し側がやめた要求は、失敗として記録も包み直しもせずに投げる", async () => {
    const controller = new AbortController();
    controller.abort();

    const error = await rejection(
      requestApi(
        (init) =>
          backendApi.GET("/api/routes/generate/{job_id}", {
            params: { path: { job_id: "job" } },
            ...init,
            signal: controller.signal,
          }),
        getOptions(OPTIONS),
      ),
    );

    expect(error.name).toBe("AbortError");
    expect(logged().filter(({ level }) => level === "error")).toEqual([]);
  });
});

describe("成功の応答の解析の失敗", () => {
  it("本文がJSONとして読めなければ、解析の失敗の文言で投げ、記録する", async () => {
    onUrl(URL_A, () => new Response("<html>", { status: 200 }));

    const error = await rejection(fetchJson(URL_A, OPTIONS));

    expect(error.message).toBe(translate("common.api.getParseFailure", { label: "資料A" }));
    expect(error.cause).toBeInstanceOf(SyntaxError);
    expect(logged().at(-1)).toEqual({
      category: "api:a",
      message: "失敗 (不正なレスポンス)",
      detail: { url: URL_A, durationMs: expect.any(Number) },
      level: "error",
    });
  });
});
