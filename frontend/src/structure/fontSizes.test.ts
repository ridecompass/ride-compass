// @vitest-environment node
/**
 * `frontend/src`の文字の大きさが、どれも`app/globals.css`の文字の段から選ばれているかを見る
 * （段の正本は docs/modules/frontend/frontend-design-system.md「3. Design Token」）。
 *
 * 見るもの: `.ts`・`.tsx`（テストを除く）の文字列の中の、Tailwindの任意値で書いた文字の大きさ（角括弧の中に
 * 長さか`length:`を書く形）と、段の名前を直に書いたもの（`ui/Text`の文字の役割を除く。部品と画面は役割で選ぶ）と、
 * `.css`の`font-size`の宣言のうち段の変数を読まないもの（コメントの中は除く）。
 * 見ないもの: 図の中の字形の大きさ（SVGの`fontSize`属性・印の`style`。図の寸法に合わせて描く絵で、文の文字ではない）。
 * この検査の本文は、見る形の文字列を書かずに組み立てる（自分も走査されるため）。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { removeTree, SRC_ROOT, walkTree, writeTree } from "./sourceTree";

const OPEN = "text-" + "\\[";
const ARBITRARY_SIZE = new RegExp(`${OPEN}(?:length:[^\\]]+|[0-9.]+(?:px|rem|em))\\]`, "g");
const CSS_FONT_SIZE = new RegExp("font-" + "size\\s*:\\s*([^;}]+)", "g");
const SCALE_VALUE = new RegExp("^var\\(--" + "text-[a-z0-9]+\\)$");
// 段の名前（`md:`等の前置きや`/行の高さ`が付いても拾う。`--text-*`の変数名は拾わない）。
const SCALE_NAME = new RegExp("(?<![a-z0-9-])" + "text-" + "(?:xs|sm|base|lg|xl|[2-9]xl)(?![a-z0-9-])", "g");
// 段の名前を書いてよいのは、文字の役割を持つここだけ。
const ROLE_OWNER = "components/ui/Text/Text.tsx";

type Finding = { file: string; text: string };

function arbitrarySizes(root: string): Finding[] {
  const findings: Finding[] = [];
  for (const { path, isDirectory } of walkTree(root)) {
    if (isDirectory || /\.test\.tsx?$/.test(path)) continue;
    const text = readFileSync(join(root, path), "utf8");
    if (/\.(ts|tsx)$/.test(path)) {
      for (const m of text.matchAll(ARBITRARY_SIZE)) findings.push({ file: path, text: m[0] });
      if (path.replaceAll("\\", "/") === ROLE_OWNER) continue;
      for (const m of text.matchAll(SCALE_NAME)) findings.push({ file: path, text: m[0] });
    } else if (path.endsWith(".css")) {
      for (const m of text.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(CSS_FONT_SIZE)) {
        const value = m[1].trim();
        if (!SCALE_VALUE.test(value) && value !== "inherit") findings.push({ file: path, text: value });
      }
    }
  }
  return findings;
}

const arbitrary = (inside: string) => `text-${"["}${inside}]`;
const fontSize = (value: string) => `font-${"size"}: ${value};`;

describe("文字の大きさ", () => {
  it("frontend/srcのものはどれも文字の段から選ぶ", () => {
    expect(arbitrarySizes(SRC_ROOT)).toEqual([]);
  });

  describe("わざと作った木で", () => {
    let root = "";
    afterEach(() => removeTree(root));

    it("任意値の長さ・length:・役割の外の段の名前・段を読まないfont-sizeを出し、役割の持ち主・変数名・色の任意値・テストのファイル・コメントは出さない", () => {
      const scale = (name: string) => `${"text"}-${name}`;
      root = writeTree({
        "a.tsx": `export const A = () => <p className="${arbitrary("13px")} ${arbitrary("0.7rem")} ${scale("sm")} md:${scale("2xl")} ${arbitrary("var(--color-muted)")} text-center" />;`,
        "b.ts": `export const b = "${arbitrary("length:var(--text-sm)")} [font-size:var(--${scale("lg")})]";`,
        "c.test.tsx": `const c = "${arbitrary("9px")} ${scale("xs")}";`,
        "d.css": `/* ${fontSize("1px")} */ .d { ${fontSize("var(--text-lg)")} } .e { ${fontSize("14px")} }`,
        "components/ui/Text/Text.tsx": `export const r = "${scale("xs")}";`,
      });
      expect(arbitrarySizes(root)).toEqual([
        { file: "a.tsx", text: arbitrary("13px") },
        { file: "a.tsx", text: arbitrary("0.7rem") },
        { file: "a.tsx", text: scale("sm") },
        { file: "a.tsx", text: scale("2xl") },
        { file: "b.ts", text: arbitrary("length:var(--text-sm)") },
        { file: "d.css", text: "14px" },
      ]);
    });
  });
});
