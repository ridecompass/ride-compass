import { cva } from "class-variance-authority";

/**
 * 文字の役割（大きさ）。globals.cssの文字の段の名前を書くのはここだけで、部品と画面は役割を選ぶ
 * （docs/modules/frontend/frontend-design-system.md「部品の層」）。色は色の役割で別に選ぶ。
 */
export const typeRole = {
  /** 単位・件数・注記のような、いちばん小さい補足。 */
  caption: "text-xs",
  /** 補いの説明・まとまりの名前。 */
  hint: "text-sm",
  /** 本文と、ボタン・選び手の文字。 */
  body: "text-base",
  /** 入力欄の文字。 */
  input: "text-lg",
  /** 区分・パネルの見出し。 */
  heading: "text-xl",
  /** ページの見出しと、走行中の大きな操作の文字。 */
  title: "text-2xl",
  /** 走行中に離れて読む字（小・中・大）。 */
  glanceSmall: "text-3xl",
  glance: "text-4xl",
  glanceLarge: "text-5xl",
} as const;

// 文の種類ごとの見た目。文字の役割に、太さと色の役割を組み合わせる。
export const textVariants = cva("", {
  variants: {
    variant: {
      /** ページの見出し。 */
      title: `${typeRole.title} font-bold`,
      /** 区分・パネルの見出し。 */
      heading: `${typeRole.heading} font-bold`,
      /** 見出しより小さい、まとまりの名前。 */
      label: `${typeRole.hint} font-bold text-[var(--color-muted)]`,
      body: typeRole.body,
      /** 補足の説明。 */
      hint: `${typeRole.hint} text-[var(--color-muted)]`,
      /** 数値の単位・件数のような、いちばん小さい補足。 */
      note: `${typeRole.caption} text-[var(--color-muted)]`,
      error: `${typeRole.body} text-[var(--color-danger-text)]`,
      /** 表示中の値について注意を促す文。誤り（`error`）と違い、操作を止めない。 */
      warning: `${typeRole.body} text-[var(--color-warning-strong)]`,
      /** 識別子・コマンド・ログのような、そのまま読む文字列。 */
      code: `font-mono ${typeRole.caption} wrap-anywhere`,
    },
  },
  defaultVariants: { variant: "body" },
});
