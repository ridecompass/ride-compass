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
      /** 識別子・コマンド・ログのような、そのまま読む文字列。 */
      code: "font-mono text-caption wrap-anywhere",
    },
  },
  defaultVariants: { variant: "body" },
});

/**
 * 色の付いた字の色。`color`（役割・段の色）に本文の色を混ぜ、同じ色合いのまま地の上で読める濃さにする（明るい画面では暗く、暗い画面では
 * 明るくなる）。割合は、いちばん薄い段の色と、暗い地に沈む濃い役割の色でも、明るい地・暗い地で 4.5:1 以上になる量。
 */
export function inkOf(color: string): string {
  return `color-mix(in srgb, ${color} 45%, var(--color-foreground))`;
}
