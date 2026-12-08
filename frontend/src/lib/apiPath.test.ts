// @vitest-environment node
/**
 * `lib/apiPath.ts`——backendが宣言したパスの`{名前}`を値で埋める。
 *
 * パスはbackendの契約（生成物`paths`のキー）しか受け付けないので、契約にあるパスを入力に使う。
 *
 * 見るもの: backendの宣言に無いパス・名前が型検査で落ちること。
 *
 * ここで見ないもの:
 * - `{名前}`の埋め方 → `lib/urlTemplate.test.ts`（この関数はそこへ渡すだけ）
 * - 埋めたパスにオリジンを付けて地図ライブラリへ渡すこと → 使う側（`features/map/layers/jmaDelivery.test.ts`等）
 */
import { describe, expect, it } from "vitest";

import { apiPath } from "@/lib/apiPath";

describe("apiPath", () => {
  // 落ちることは型検査（`tsc --noEmit`）が`@ts-expect-error`の行で見る（型が緩むと、使われない印として落ちる）。
  it("backendの宣言に無いパス・名前は型検査で落ちる", () => {
    const neverCalled = () => {
      // @ts-expect-error backendの宣言に無いパス。
      apiPath("/api/no-such-endpoint");
      // @ts-expect-error 宣言に無い名前は埋められない。
      apiPath("/api/routes/generate/{job_id}", { id: "abc" });
    };
    expect(neverCalled).toBeTypeOf("function");
  });
});
