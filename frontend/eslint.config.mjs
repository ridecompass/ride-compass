import { readdirSync } from "node:fs";
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

/** かな・カタカナ・漢字を1字でも含む文字列。 */
const JAPANESE = "/[\\u3040-\\u30ff\\u3400-\\u9fff]/";
const SCREEN_TEXT_MESSAGE =
  "画面の文は messages/ja.json に置き、ID で引く（docs/modules/frontend/frontend-design-system.md「5-4. 画面の語」）。";

const FEATURES_DIR = "src/features";
const FEATURES = readdirSync(new URL(FEATURES_DIR, import.meta.url), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);
const CROSS_FEATURE_MESSAGE =
  "機能は互いを読まない。2つの機能が要るものは共有の層（components・hooks・services・lib）へ置く（docs/architecture/directory-layout.md「frontend」）。";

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
  // 機能（src/features/<機能>）から別の機能を読む import を落とす。別名（@/）も相対の道も、解いた先のファイルで見る。
  {
    files: ["src/features/**"],
    rules: {
      "import/no-restricted-paths": [
        "error",
        {
          basePath: import.meta.dirname,
          zones: FEATURES.map((feature) => ({
            target: `./${FEATURES_DIR}/${feature}`,
            from: `./${FEATURES_DIR}`,
            except: [`./${feature}`],
            message: CROSS_FEATURE_MESSAGE,
          })),
        },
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
