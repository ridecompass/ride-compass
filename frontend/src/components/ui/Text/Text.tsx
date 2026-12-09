import { cva } from "class-variance-authority";

// 文の種類ごとの見た目。文字の役割に、太さと色の役割を組み合わせる。
/**
 * 文字の色の役割。色の値は globals.css の色の変数で、画面は役割を選ぶ。
 */
export const tone = {
  /** 地の上の本文の色（親の色を戻す）。 */
  base: "text-foreground",
  /** 補いの文・単位・まとまりの名前。 */
  muted: "text-muted",
  /** 補いよりも引いて見せる値（図の目盛り・目安）。 */
  faint: "text-muted-strong",
  /** 使われていない・状態の添え書き。 */
  neutral: "text-neutral",
  /** 選んでいる・良くなった・操作できる印。 */
  accent: "text-accent-text",
  danger: "text-danger-text",
  warning: "text-warning-strong",
  /** 合成したルート・悪くなった差。 */
  splice: "text-route-splice",
  /** 強い色の面の上の文字。 */
  onAccent: "text-white",
} as const;

/** 字の太さの役割。見出し・名前は `bold`、値の強めは `strong`、親の太さを戻すのは `normal`。 */
export const weight = { normal: "font-normal", strong: "font-semibold", bold: "font-bold" } as const;

/** 文の行に並べる小さな印（12〜14pxのアイコン）を、文字の並びの下端にそろえる。 */
export const inlineGlyph = "inline-flex align-[-2px]";

/** 行の高さの役割。1行の数字・記号は `none`、折り返す短い名前は `tight`、本文は既定（書かない）。 */
export const leading = { none: "leading-none", tight: "leading-tight", normal: "leading-normal" } as const;

export const textVariants = cva("", {
  variants: {
    variant: {
      /** ページの見出し。 */
      title: `text-title ${weight.bold}`,
      /** 区分・パネルの見出し。 */
      heading: `text-heading ${weight.bold}`,
      /** 見出しより小さい、まとまりの名前。 */
      label: `text-hint ${weight.bold} ${tone.muted}`,
      body: "text-body",
      /** 補足の説明。 */
      hint: `text-hint ${tone.muted}`,
      /** 数値の単位・件数のような、いちばん小さい補足。 */
      note: `text-caption ${tone.muted}`,
      error: `text-body ${tone.danger}`,
      /** 表示中の値について注意を促す文。誤り（`error`）と違い、操作を止めない。 */
      warning: `text-body ${tone.warning}`,
      /** 識別子・コマンド・ログのような、そのまま読む文字列。 */
      code: `font-mono text-caption wrap-anywhere`,
    },
  },
  defaultVariants: { variant: "body" },
});
