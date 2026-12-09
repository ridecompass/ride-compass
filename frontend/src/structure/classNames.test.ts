// @vitest-environment node
/**
 * `frontend/src`に書いた色・枠・影のクラスが、どれも Tailwind に作られるかを見る。色は`app/globals.css`の`@theme inline`が
 * 名前を付けたものだけが作られ、綴り違い（`bg-surfce`）や Tailwind の既定の色（`text-red-500`）は、Tailwind が何も言わずに
 * クラスを作らない（docs/modules/frontend/frontend-design-system.md「3. Design Token」）。
 *
 * 見るもの: `.ts`・`.tsx`（テストとテストの足場`testing/`を除く）の文字列の中の、色・枠・輪・影のユーティリティの形の語
 * （前置き付きを含む）。クラスになりえない語（`"`・`;`・`<`を含む・括弧の外に`=`がある・`:`で終わる。SVGやstyleの文字列）と、
 * MapLibre のスタイルの属性と式の名前（`text-field`・`to-number`等。style-spec の定義から引く）は除く。
 * 作られるかは、`globals.css`を Tailwind の`compile`に読ませて、語ごとに出力が増えるかで決める（Tailwind 自身が判定する）。
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { expressions, latest } from "@maplibre/maplibre-gl-style-spec";
import { compile } from "tailwindcss";
import { describe, expect, it } from "vitest";

import { THEME_SHADOWS, THEME_TEXT } from "@/lib/cn";

import { SRC_ROOT, walkTree } from "./sourceTree";

const TAILWIND_ROOT = dirname(dirname(createRequire(import.meta.url).resolve("tailwindcss")));
// 前置き（`hover:`・`data-[…]:`等）と`!`を除いた本体が、色・枠・輪・影のユーティリティで始まる語。
const UTILITY =
  /^(?:[a-z0-9\-[\]=&_>*@/.()]+:)*!?(?:text|bg|border(?:-[trblxyse])?|fill|stroke|ring|inset-ring|outline|decoration|divide|accent|caret|from|via|to|shadow)-[a-z0-9[]/;
const NOT_A_CLASS = /["';<]|=(?![^[]*\])|:$/;
const MAPLIBRE_NAMES = new Set([
  ...Object.keys(expressions),
  ...Object.keys(latest.layer.type.values),
  ...Object.entries(latest).flatMap(([key, spec]) => (/^(layout|paint)_/.test(key) ? Object.keys(spec) : [])),
]);
const STRING = /"([^"\n]*)"|`([^`]*)`/g;
const INTERPOLATION = /\$\{[^}]*\}/g;

const GLOBALS_CSS = readFileSync(join(SRC_ROOT, "app/globals.css"), "utf8");

async function tailwind() {
  return compile(GLOBALS_CSS, {
    base: join(SRC_ROOT, "app"),
    loadStylesheet: async (id, base) => {
      const path = id === "tailwindcss" ? join(TAILWIND_ROOT, "index.css") : resolve(base, id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
}

/** 語ごとに、Tailwind がクラスを作らなかったもの。 */
async function notGenerated(words: string[]): Promise<string[]> {
  const compiler = await tailwind();
  let size = compiler.build([]).length;
  const missing: string[] = [];
  for (const word of [...new Set(words)].sort()) {
    const next = compiler.build([word]).length;
    if (next === size) missing.push(word);
    size = next;
  }
  return missing;
}

function utilityWords(root: string): string[] {
  const words: string[] = [];
  for (const { path, isDirectory } of walkTree(root)) {
    if (isDirectory || !/\.tsx?$/.test(path) || /\.test\.tsx?$/.test(path) || path.startsWith("testing/")) continue;
    for (const s of readFileSync(join(root, path), "utf8").matchAll(STRING)) {
      for (const word of (s[1] ?? s[2].replace(INTERPOLATION, " ")).split(/\s+/)) {
        if (UTILITY.test(word) && !NOT_A_CLASS.test(word) && !MAPLIBRE_NAMES.has(word)) words.push(word);
      }
    }
  }
  return words;
}

describe("色・枠・影のクラス", () => {
  it("frontend/src のものはどれも Tailwind に作られる", async () => {
    expect(await notGenerated(utilityWords(SRC_ROOT))).toEqual([]);
  });

  it.each([
    { kind: "shadow", known: THEME_SHADOWS },
    { kind: "text", known: THEME_TEXT },
  ])("lib/cn が知る $kind の名前は、globals.css の @theme の名前と同じ", ({ kind, known }) => {
    const names = [...GLOBALS_CSS.matchAll(new RegExp(`^\\s*--${kind}-([a-z0-9-]+):`, "gm"))].map((m) => m[1]);
    expect([...known].sort()).toEqual([...new Set(names)].sort());
  });

  it("テーマの色・前置き付き・透明度付きは作られ、綴り違いと既定の色は作られない", async () => {
    expect(
      await notGenerated([
        "text-muted",
        "hover:bg-surface-hover",
        "bg-surface/80",
        "data-[state=on]:inset-ring-accent",
        "bg-surfce",
        "text-red-500",
      ]),
    ).toEqual(["bg-surfce", "text-red-500"]);
  });
});
