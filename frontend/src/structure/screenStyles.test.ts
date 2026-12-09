// @vitest-environment node
/**
 * 画面の層（`features/`・`app/`）が、見た目（色・字の太さ・行の高さ・角・影・長さを直に書いた大きさ）を直に書かず、部品の役割を選ぶかを見る
 * （層の決まりは docs/modules/frontend/frontend-design-system.md「1」の層の表。画面は並べ方〔flex・grid・gap・位置・幅〕だけを書く）。
 *
 * 見るもの: 画面の層の `.ts`・`.tsx`（テストを除く）の文字列の中の、Tailwind の色（`app/globals.css`の`@theme inline`が名前を
 * 付けた色・角括弧の色の変数と色の値）・字の太さ・
 * 行の高さ・角・影のクラスと、幅・高さ・縦の位置を角括弧の長さ（`h-[44px]`・`max-w-[12em]`・`max-h-[70vh]`）で書いたクラス。
 * 前置き（`hover:`・`data-[…]:`等）が付いても拾う。ほかの値から計算する形（`calc`・`min()`・変数）と段の値（`max-w-45`）は並べ方として拾わない。
 * 見ないもの: 部品の層（`components/`）。`style`で渡すデータの色（図・地図・段階の色。値がデータから決まる）。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { removeTree, SRC_ROOT, walkTree, writeTree } from "./sourceTree";

// テーマの色の名前（`muted`・`white`等）。長い名前から当てて、`surface-2`を`surface`で切らない。
const THEME_COLORS = [
  .../@theme inline \{([^}]*)\}/
    .exec(readFileSync(join(SRC_ROOT, "app/globals.css"), "utf8"))![1]
    .matchAll(/--color-([a-z0-9-]+):/g),
]
  .map((m) => m[1])
  .sort((a, b) => b.length - a.length)
  .join("|");
const PREFIX = String.raw`(?<![\w\-\[])(?:[a-z0-9\-\[\]=&_>*:@/]+:)?`;
const STYLE = new RegExp(
  PREFIX +
    "(?:" +
    [
      String.raw`(?:text|bg|border(?:-[trblxyse])?|fill|stroke|outline|ring|inset-ring|decoration|from|via|to|accent|caret|divide|shadow)-(?:\[(?:var\(--(?:color|foreground|background)|#|rgb|hsl|color-mix)[^\]]*\]|(?:${THEME_COLORS})(?:/\d+)?)`,
      String.raw`font-(?:thin|light|normal|medium|semibold|bold|extrabold|black)`,
      String.raw`leading-(?:none|tight|snug|normal|relaxed|loose|\d+|\[[^\]]+\])`,
      String.raw`rounded(?:-(?:none|sm|md|lg|xl|2xl|3xl|full|[trblse]{1,2}(?:-[a-z0-9]+)?|\[[^\]]+\]))?`,
      String.raw`shadow(?:-(?:none|sm|md|lg|xl|2xl|inner|float|\[[^\]]+\]))?`,
      String.raw`(?:w|h|size|min-w|min-h|max-w|max-h|basis|align)-\[-?[\d.]+(?:px|rem|em|ch|vh|vw|svh|dvh|lvh|svw|dvw|lvw)\]`,
    ].join("|") +
    String.raw`)(?![\w-])`,
  "g",
);
const STRING = /"([^"\n]*)"|`([^`]*)`/g;
const SCREEN = /^(?:features|app)\//;
// テンプレートの`${…}`の中（役割・変数の名前）は見ない。
const INTERPOLATION = /\$\{[^}]*\}/g;

function screenStyles(root: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const { path, isDirectory } of walkTree(root)) {
    const file = path.replaceAll("\\", "/");
    if (isDirectory || !SCREEN.test(file) || !/\.tsx?$/.test(file) || /\.test\.tsx?$/.test(file)) continue;
    const tokens = [...readFileSync(join(root, path), "utf8").matchAll(STRING)].flatMap((s) =>
      [...(s[1] ?? s[2].replace(INTERPOLATION, " ")).matchAll(STYLE)].map((m) => m[0]),
    );
    if (tokens.length > 0) found.set(file, tokens);
  }
  return found;
}

describe("画面の層の見た目", () => {
  it("画面の層は見た目を直に書かず、部品の役割を選ぶ", () => {
    expect(Object.fromEntries(screenStyles(SRC_ROOT))).toEqual({});
  });

  describe("わざと作った木で", () => {
    let root = "";
    afterEach(() => removeTree(root));

    it("画面の層の色・太さ・行の高さ・角・影・長さを直に書いた大きさを前置きごと拾い、並べ方・部品の層・テスト・文字列の外は拾わない", () => {
      root = writeTree({
        "features/a/A.tsx": `export const A = () => <p className="flex gap-2 w-[min(3rem,50%)] max-w-45 h-[44px] text-muted hover:bg-black/40 bg-surface-2/75 inset-ring-accent text-sm border-2 font-semibold leading-none rounded-full shadow-float data-[on=true]:border-[#444]" style={{ color }} />;`,
        "app/b.ts": "export const b = `rounded-sm text-white md:max-h-[70vh] w-[30ch] max-w-[90dvw]`;",
        "components/ui/C.tsx": 'export const c = "text-muted rounded-sm";',
        "features/a/A.test.tsx": 'const d = "font-bold";',
      });
      expect(Object.fromEntries(screenStyles(root))).toEqual({
        "features/a/A.tsx": [
          "h-[44px]",
          "text-muted",
          "hover:bg-black/40",
          "bg-surface-2/75",
          "inset-ring-accent",
          "font-semibold",
          "leading-none",
          "rounded-full",
          "shadow-float",
          "data-[on=true]:border-[#444]",
        ],
        "app/b.ts": ["rounded-sm", "text-white", "md:max-h-[70vh]", "w-[30ch]", "max-w-[90dvw]"],
      });
    });
  });
});
