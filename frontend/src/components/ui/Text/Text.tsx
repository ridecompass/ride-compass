import { cva } from "class-variance-authority";

// 文の種類ごとの見た目（大きさ・太さ・色の組）。
export const textVariants = cva("", {
  variants: {
    variant: {
      /** ページの見出し。 */
      title: "text-title font-bold",
      /** 区分・パネルの見出し。 */
      heading: "text-heading font-bold",
      /** 見出しより小さい、まとまりの名前。 */
      label: "text-hint font-bold text-muted",
      body: "text-body",
      /** 補足の説明。 */
      hint: "text-hint text-muted",
      /** 数値の単位・件数のような、いちばん小さい補足。 */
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
