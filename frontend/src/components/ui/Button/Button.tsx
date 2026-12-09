import { cva, type VariantProps } from "class-variance-authority";
import { forwardRef } from "react";
import { cn } from "@/lib/cn";
import { typeRole } from "@/components/ui/Text/Text";

// 押すと1回動く操作のボタン。画面のボタンはすべてこれか、押して切り替える`Toggle`・
// 1つを選ぶ`ToggleGroup`・`Tabs`を使う（見た目はここだけが決める）。押せる所の下限（44px四方）は、どの大きさでもここが持つ
// （docs/modules/frontend/frontend-design-system.md「5-1. 押せる所とボタンの形」）。
/**
 * 押せる所の土台。`Button`・`Toggle`・`ToggleGroup`・`Tabs`が共有する: 44px四方以上・文字を縮めない・中の記号は字の1.2倍
 * （本文15pxで18px。Material 3 のボタンの記号と同じ大きさ。記号の大きさを画面で決めない）。大きさを呼び出し側に任せる型だけが
 * 記号を`[&_svg]:size-auto`（指定どおり）に戻す。
 */
/** 地図の右の列の縁。地図の色と3:1以上で見分けられる濃さにする（白い面は明るい地図に溶ける）。列の囲みとボタンが共有する。 */
export const mapCtrlEdge = "shadow-[0_0_0_1px_var(--color-muted)]";

export const pressable =
  "inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center whitespace-nowrap transition-colors disabled:cursor-default [&_svg]:size-[1.2em] [&_svg]:shrink-0";

export const buttonVariants = cva(
  cn(pressable, "justify-center gap-1 border font-normal leading-none disabled:opacity-50"),
  {
    variants: {
      variant: {
        /** 画面の主操作（ルート生成・保存）。 */
        primary:
          "border-[var(--color-accent)] bg-[var(--color-accent)] font-semibold text-white hover:enabled:border-[var(--color-accent-strong)] hover:enabled:bg-[var(--color-accent-strong)]",
        secondary:
          "border-[var(--color-border-strong)] bg-[var(--color-surface)] text-[var(--foreground)] hover:enabled:border-[var(--color-accent)] data-[state=open]:border-[var(--color-accent)] data-[state=open]:text-[var(--color-accent-text)]",
        /** 枠の無い控えめな操作（閉じる・消す・戻る）。 */
        ghost:
          "border-transparent bg-transparent text-[var(--color-muted)] hover:enabled:text-[var(--foreground)] hover:enabled:bg-[var(--color-surface-hover)]",
        danger:
          "border-[var(--color-danger)] bg-[var(--color-surface)] text-[var(--color-danger-text)] hover:enabled:bg-[var(--color-danger-muted)]",
        warning:
          "border-[var(--color-warning-strong)] bg-transparent text-[var(--color-warning-strong)] hover:enabled:bg-[var(--color-warning-soft)]",
        /** 値を1段ずつ動かす（−／＋、◀／▶）。隣の主役の入力より目立たせないよう枠線だけにする。 */
        stepper:
          "border-[var(--color-border)] bg-transparent font-semibold text-[var(--color-accent-text)] hover:enabled:border-[var(--color-accent)] disabled:text-[var(--color-muted)]",
        /** 地図の上に浮かせる操作。親が`pointer-events: none`で地図の操作を通すため自分だけ戻す。
         * `touch-action: none`は、2本指のピンチの片方がボタンに乗ったときにブラウザがページの
         * ジェスチャーとして扱い、地図のピンチが効かなくなるのを止める。タップの既定ハイライトは、端末によって
         * 消えるのが遅れ、押した後も枠が青く見えるため消す。縁は`mapCtrl`と同じく、地図の色と見分けられる濃さにする。 */
        float:
          "pointer-events-auto touch-none border-[var(--color-muted)] bg-[var(--color-surface)] text-[var(--foreground)] shadow-float [-webkit-tap-highlight-color:transparent] hover:enabled:border-[var(--color-accent)]",
        /** 地図右上の操作の列に並ぶボタン。寸法はglobals.cssの--map-ctrl-*（縦積みの位置計算と共有）。縁の線は、地図の色と3:1以上で
         * 見分けられる濃さにする（白い面は明るい地図に溶ける）。 */
        mapCtrl: `pointer-events-auto touch-none rounded-[4px] border-0 bg-[var(--color-surface)] text-[var(--foreground)] ${mapCtrlEdge} data-[state=open]:shadow-[0_0_2px_2px_#0096ff] [&_svg]:size-[var(--map-ctrl-icon-size)]`,
        /** メニューの1行（押すと1回動く。切り替えの行は`Toggle`の`menu`）。 */
        menu: "justify-start gap-2 border-0 bg-transparent text-left text-[var(--foreground)] hover:enabled:bg-[var(--color-surface-2)]",
        /** 見出し脇の(i)。開いている間はアクセント色。 */
        info: "border-0 bg-transparent text-[var(--color-muted)] aria-expanded:text-[var(--color-accent-text)]",
      },
      size: {
        /** 文字のボタン（文字の左にアイコンを添えてよい）。文字のボタンの大きさはこれ1つ。 */
        md: cn(typeRole.body, "rounded-sm px-3.5"),
        /** 四角のアイコンボタン。誰でも分かる記号（閉じる・戻る・拡大縮小・現在地・その他・共有）だけに使い、名前は`aria-label`で渡す
         * （docs/modules/frontend/frontend-design-system.md「5-1. 押せる所とボタンの形」）。丸くするときは`shape: "pill"`と組む。 */
        icon: cn(typeRole.body, "size-11 rounded-sm"),
        /** 窓・小窓・案内を閉じる✕（`ghost`と組む）。✕は細い字形なので、控えめな色にせず文字の色で描く。 */
        close: cn(typeRole.heading, "size-11 rounded-sm text-[var(--foreground)]"),
        /** 地図右上の列の1段。 */
        mapCtrl: "h-[var(--map-ctrl-button-size)] w-[var(--map-ctrl-column-width)] flex-col gap-0.5",
        /** 大きさを中身と呼び出し側に任せる（infoの(i)等）。余白は既定の0のまま。 */
        bare: "[&_svg]:size-auto",
      },
      shape: {
        default: "",
        pill: "rounded-full",
      },
    },
    defaultVariants: {
      variant: "secondary",
      size: "md",
      shape: "default",
    },
  },
);

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  /**
   * 使い方の文。説明を見る状態（`components/UsageGuide/UsageGuide.tsx`）でこの部品を押すと出る。`null`は説明を見る状態の
   * 無い画面（管理画面・エラー画面）と説明を見る状態自身の部品だけが渡す（`structure/usageText.test.ts`が見る）。
   */
  usage: string | null;
}

/**
 * 地図の上のボタン（`mapCtrl`等）のアイコンの下に添える短い名前（誰でも分かる記号でないアイコンに添える）。読み上げの名前（`aria-label`）は、この文字を
 * そのまま含める（docs/modules/frontend/frontend-design-system.md「5-1. 押せる所とボタンの形」）。
 */
export function MapCtrlLabel({ children }: { children: string }) {
  return <span className={cn(typeRole.caption, "leading-none font-semibold")}>{children}</span>;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, shape, type = "button", usage, ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(buttonVariants({ variant, size, shape }), className)}
      data-usage={usage ?? undefined}
      {...props}
    />
  );
});
