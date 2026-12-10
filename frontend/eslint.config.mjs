import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

/** かな・カタカナ・漢字を1字でも含む文字列。 */
const JAPANESE = "/[\\u3040-\\u30ff\\u3400-\\u9fff]/";
const SCREEN_TEXT_MESSAGE =
  "画面の文は messages/ja.json に置き、ID で引く（docs/modules/frontend/frontend-design-system.md「5-4. 画面の語」）。";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // 部品の JSX の中に直に書いた日本語の文を落とす。react/jsx-no-literals は記号や数字の字句まで拾うので、日本語の字を含むものに絞る。
  // テストと src/testing の作り物の部品は、画面に出ない文を書くので外す。
  {
    files: ["src/**/*.tsx"],
    ignores: ["**/*.test.tsx", "src/testing/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        { selector: `JSXText[value=${JAPANESE}]`, message: SCREEN_TEXT_MESSAGE },
        { selector: `JSXElement Literal[value=${JAPANESE}]`, message: SCREEN_TEXT_MESSAGE },
        { selector: `JSXElement TemplateElement[value.raw=${JAPANESE}]`, message: SCREEN_TEXT_MESSAGE },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
