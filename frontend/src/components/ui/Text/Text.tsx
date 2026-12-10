import { cva } from "class-variance-authority";

// 文の種類ごとの見た目（大きさ・太さ・色の組）。板と小窓の中は主・本・従・補・小の5段だけを使う
// （docs/modules/frontend/frontend-design-system.md「5-0. 文字の主従の型」）。
export const textVariants = cva("", {
  variants: {
    variant: {
      /** 板の外の、ページの見出し。 */
      title: "text-title font-bold",
      /** 主: 板と小窓の見出し・強めた値。本より一段大きく、太さでも目立たせる。 */
      heading: "text-heading font-bold",
      /** 従: まとまりの名前。 */
      label: "text-hint font-bold text-muted",
      /** 本: 行の名前・入れた値・選択肢。 */
      body: "text-body",
      /** 補: 単位・説明。 */
      hint: "text-hint text-muted",
      /** 小: 目盛り・件数・地図の部品の名前。 */
      note: "text-caption text-muted",
      error: "text-body text-danger-text",
      /** 表示中の値について注意を促す文。誤り（`error`）と違い、操作を止めない。 */
      warning: "text-body text-warning-strong",
      /** 識別子・コマンド・ログのような、そのまま読む文字列。 */
      code: "font-mono text-caption wrap-anywhere",
    },
  },
  defaultVariants: { variant: "body" },
});
