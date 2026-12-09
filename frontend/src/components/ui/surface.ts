/**
 * 線・面・角・影の役割（層1。値は globals.css の色の変数・`--radius-*`・`--shadow-float`）。
 * 画面は役割を選び、並べ方だけを書く（画面の層の見た目は `structure/screenStyles.test.ts` が落とす）。
 */

/** 区切りの線と枠。 */
export const line = {
  top: "border-t border-[var(--color-border)]",
  bottom: "border-b border-[var(--color-border)]",
  /** 字下げした中身の左の縦線。 */
  start: "border-l-2 border-[var(--color-border)]",
  /** 縦に並べた2つの間の線（幅1px の要素）。 */
  rule: "bg-[var(--color-border)]",
  /** 小さい箱の枠。 */
  box: "rounded-sm border border-[var(--color-border)]",
  /** 押せる・入れられる箱の枠。 */
  control: "rounded-sm border border-[var(--color-border-strong)]",
  /** 選んでいる・変えた値の枠の色。 */
  accent: "border-[var(--color-accent)]",
  /** 手当てが要るものの枠の色。 */
  alert: "border-[var(--color-danger)]",
  /** 押して入れている状態の内側の輪（地図の右の列のボタン）。 */
  active: "shadow-[inset_0_0_0_2px_var(--color-accent)]",
  /** 入れてほしい所を示す内側の輪。 */
  attention: "border-[var(--color-warning)]! shadow-[inset_0_0_0_1px_var(--color-warning)]",
  /** 並んだ印をつなぐ点線（縦）。 */
  connector: "border-l-2 border-dotted border-[var(--color-border-strong)]",
  /** 地図の上で今の範囲を示す枠。どの地の色の上でも見えるよう白い縁を添える。 */
  frame: "border-2 border-[var(--color-accent-strong)] shadow-[0_0_0_1px_white]",
  /** 地の色の縁（並んだ印を、下を通る線から切り離す）。 */
  cutout: "border-[var(--background)]",
  /** 色の面の上の印を、下の絵から切り離す白い縁。 */
  halo: "border-[3px] border-white",
} as const;

/** 面の色。 */
export const surface = {
  /** 地の色（重ねた面・固定した列の背景）。 */
  base: "bg-[var(--color-surface)]",
  /** ページの地の色（流れる中身の上に固定した帯）。 */
  page: "bg-[var(--background)]",
  /** 地から1段沈めた面。 */
  sunken: "bg-[var(--color-surface-2)]",
  /** 選んでいる行・項目。 */
  selected: "border-[var(--color-accent)] bg-[var(--color-accent-bg)]",
  /** 強い色の面（数の印・走行中の操作）。上の文字は `tone.onAccent`。 */
  accent: "bg-[var(--color-accent)]",
  /** 使われていない値の帯。 */
  inactive: "bg-[var(--color-border-strong)]",
  /** 指している行・まとまり。 */
  hover: "bg-[var(--color-surface-hover)]",
  /** 図の上に重ねる札の地（下の絵が透けて見え、文字が読める）。 */
  veil: "bg-[color-mix(in_srgb,var(--color-surface-2)_75%,transparent)]",
  /** 窓の後ろの暗幕。 */
  scrim: "bg-black/40",
} as const;

/** 角の形。 */
export const shape = {
  /** 丸い点・数の印・丸いボタン。 */
  pill: "rounded-full",
  /** 小さい箱。 */
  box: "rounded-sm",
  /** 面。 */
  card: "rounded-md",
  /** 地図の上の大きな面。 */
  panel: "rounded-lg",
  /** 列にまとめた部品の角を消す。 */
  square: "rounded-none",
  /** 縦の列の上の段（下の角を消す）。 */
  stackTop: "rounded-b-none",
  /** 縦の列の下の段（上の角を消す）。 */
  stackBottom: "rounded-t-none",
} as const;

/** 走行中の黒い画面（光る所を小さくする）。 */
export const dark = {
  /** 黒の地。押しても色を変えない。 */
  screen: "bg-black hover:enabled:bg-black",
  /** 黒の地に置く文字と縁の暗い灰色。ちらっと見て読める明るさにする。 */
  dim: "text-[#666] border-[#444] hover:enabled:text-[#666]",
} as const;

/** 浮かせる影。 */
export const elevation = {
  /** 地図・中身の上に浮かせる。 */
  float: "shadow-float",
  /** 部品の既定の影を消す。 */
  none: "shadow-none",
} as const;
