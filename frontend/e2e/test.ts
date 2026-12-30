import { test as base, type Browser, type BrowserContext, type BrowserContextOptions } from "@playwright/test";

export { expect } from "@playwright/test";

/**
 * どのテストもブラウザの日付（`Date`）をこの時刻に止める（止めないと、回した時刻・日付しだいで結果が変わる）。タイマーは止めない。
 * テストの側で日時を組むときも、実時間ではなくこの時刻から組む。
 * 位置の時刻（`GeolocationPosition.timestamp`）はブラウザが実時間で付けて止まらないので、`Date`との差（経過時間・到着の見込み）を確かめない。
 */
export const FROZEN_AT = new Date("2026-01-01T00:00:00Z");

/** 日付を`FROZEN_AT`に止めた文脈で動く`test`。spec は`@playwright/test`でなくここから取る。 */
export const test = base.extend({
  context: async ({ context }, provide) => {
    await context.clock.setFixedTime(FROZEN_AT);
    await provide(context);
  },
});

/** 自分で文脈を作るテストの`browser.newContext`の代わり。日付を`FROZEN_AT`に止めて返す。 */
export async function newFrozenContext(browser: Browser, options: BrowserContextOptions): Promise<BrowserContext> {
  const context = await browser.newContext(options);
  await context.clock.setFixedTime(FROZEN_AT);
  return context;
}
