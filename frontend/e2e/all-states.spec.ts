import { expect, newFrozenContext, test } from "./test";
import { installApiMocks } from "./apiMocks";
import { installMapFinder } from "./liveMap";
import { scanPinch, scanSpacingUtilities } from "./componentScans";
import { installPageHelpers } from "./pageHelpers";
import { scanLayout, scanOverflowingContent } from "./scans";
import {
  BASES,
  WIDTHS,
  assertWidthsStraddleBreakpoint,
  enterFace,
  generate,
  installScanMocks,
  openApp,
  resetPhase,
  editRoute,
  traverse,
} from "./states";

// 観点1〜3（パターン4）の走査を、画面の全状態へ当てる。状態は states.ts が画面から辿る
// （幅 × 段階とスマホ幅の板の顔を土台に、最前面で押せる開閉の部品を押せる限り）。配置の検査は状態ごと、部品の検査は
// 土台ごとに各部品1回。観点2（ピンチ）はタッチの文脈（モバイル幅）だけで見る。
// 土台ごとに1本にしてあり、CIでは幅ごとのジョブの中で土台を別の worker で並べて走らせる。
// 各土台は開き直したページで、前の段階と同じ段取り（生成・ルート編集）と顔へ移る段取りを踏んでから辿る。

for (const base of BASES) {
  test(`全状態の走査: ${base.name}`, async ({ browser }) => {
    test.setTimeout(120_000);
    const started = Date.now();
    const { width, phase, face } = base;
    const touch = width === "mobile";
    const context = await newFrozenContext(browser, { viewport: WIDTHS[width], isMobile: touch, hasTouch: touch });
    const page = await context.newPage();
    await page.addInitScript(installPageHelpers);
    await page.addInitScript(installMapFinder);
    await installApiMocks(page);
    await installScanMocks(page);
    const client = await context.newCDPSession(page);
    await client.send("Accessibility.enable");
    await client.send("DOM.enable");
    const resolved = new Map<number, string>();

    // 違反 → 最初に見つかった状態の道筋。
    const problems = new Map<string, string>();
    const counts = { widgets: 0, viaContainer: 0, overflowable: 0, spacing: 0, pinches: 0 };

    await openApp(page);
    await assertWidthsStraddleBreakpoint(page);
    if (phase === "生成後") await generate(page, width);
    if (phase === "編集の候補") await editRoute(page, width);
    if (face) await enterFace(page, face);
    await resetPhase(page);
    const phaseStarted = Date.now();
    const result = await traverse(page, base.name, async (path) => {
      const record = (problem: string) => {
        if (!problems.has(problem)) problems.set(problem, path);
      };
      const layout = await scanLayout(page, client, resolved);
      counts.widgets += layout.checked;
      counts.viaContainer += layout.viaContainer;
      layout.problems.forEach(record);
      const overflowing = await scanOverflowingContent(page);
      counts.overflowable += overflowing.checked;
      overflowing.problems.forEach(record);
      const spacing = await scanSpacingUtilities(page);
      counts.spacing += spacing.checked;
      spacing.problems.forEach(record);
      if (touch) {
        const pinch = await scanPinch(page, client);
        counts.pinches += pinch.checked;
        pinch.problems.forEach(record);
      }
    });
    result.problems.forEach((problem) => problems.set(problem, base.name));
    // 辿る部品が1つも見つからなければ、土台しか見ていない（列挙が空振りしている）。
    expect(result.states, `${base.name}: 開いた状態が1件も無い`).toBeGreaterThan(1);
    console.log(
      `全状態の走査 ${base.name}: ${result.states}状態（${Math.round((Date.now() - phaseStarted) / 1000)}秒）、` +
        `横幅の検査 ${counts.widgets}件（うち横スクロールする容器で判定 ${counts.viaContainer}件）・はみ出しの検査 ` +
        `${counts.overflowable}件・余白ユーティリティ ${counts.spacing}件・ピンチ ` +
        `${counts.pinches}件、計${Math.round((Date.now() - started) / 1000)}秒`,
    );
    const report = [...problems.entries()].map(([problem, path]) => `${problem} ← ${path}`);
    expect(report, `${base.name} の違反`).toEqual([]);
    await context.close();
  });
}
