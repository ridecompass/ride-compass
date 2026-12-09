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
/**
 * 文字の色の役割。色の値は globals.css の色の変数で、画面は役割を選ぶ（画面の層の見た目は `structure/screenStyles.test.ts` が落とす）。
 */
export const tone = {
  /** 地の上の本文の色（親の色を戻す）。 */
  base: "text-[var(--foreground)]",
  /** 補いの文・単位・まとまりの名前。 */
  muted: "text-[var(--color-muted)]",
  /** 補いよりも引いて見せる値（図の目盛り・目安）。 */
  faint: "text-[var(--color-muted-strong)]",
  /** 使われていない・状態の添え書き。 */
  neutral: "text-[var(--color-neutral)]",
  /** 選んでいる・良くなった・操作できる印。 */
  accent: "text-[var(--color-accent-text)]",
  danger: "text-[var(--color-danger-text)]",
  warning: "text-[var(--color-warning-strong)]",
  /** 合成したルート・悪くなった差。 */
  splice: "text-[var(--color-route-splice)]",
  /** 強い色の面の上の文字。 */
  onAccent: "text-white",
} as const;

/** 字の太さの役割。見出し・名前は `bold`、値の強めは `strong`、親の太さを戻すのは `normal`。 */
export const weight = { normal: "font-normal", strong: "font-semibold", bold: "font-bold" } as const;

/** 行の高さの役割。1行の数字・記号は `none`、折り返す短い名前は `tight`、本文は既定（書かない）。 */
export const leading = { none: "leading-none", tight: "leading-tight", normal: "leading-normal" } as const;

export const textVariants = cva("", {
  variants: {
    variant: {
      /** ページの見出し。 */
      title: `${typeRole.title} ${weight.bold}`,
      /** 区分・パネルの見出し。 */
      heading: `${typeRole.heading} ${weight.bold}`,
      /** 見出しより小さい、まとまりの名前。 */
      label: `${typeRole.hint} ${weight.bold} ${tone.muted}`,
      body: typeRole.body,
      /** 補足の説明。 */
      hint: `${typeRole.hint} ${tone.muted}`,
      /** 数値の単位・件数のような、いちばん小さい補足。 */
      note: `${typeRole.caption} ${tone.muted}`,
      error: `${typeRole.body} ${tone.danger}`,
      /** 表示中の値について注意を促す文。誤り（`error`）と違い、操作を止めない。 */
      warning: `${typeRole.body} ${tone.warning}`,
      /** 識別子・コマンド・ログのような、そのまま読む文字列。 */
      code: `font-mono ${typeRole.caption} wrap-anywhere`,
    },
  },
  defaultVariants: { variant: "body" },
});
