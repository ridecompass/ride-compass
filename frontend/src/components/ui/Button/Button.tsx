import { cva, type VariantProps } from "class-variance-authority";
import { forwardRef } from "react";
import { BackMark, CloseMark } from "@/components/ui/icons/marks";
import { NO_NAME_TOOLTIP_ATTRIBUTE } from "@/components/ui/usageMarks";
import { cn } from "@/lib/cn";

// 押すと1回動く操作のボタン。画面のボタンはすべてこれか、押して切り替える`Toggle`・
// 1つを選ぶ`ToggleGroup`・`Tabs`を使う（見た目はここだけが決める）。見た目の高さは重要度と主従の段（主役の操作 40px・
// 主な選択と行 36px・脇の操作 28px）で大きさが決め、押せる所の下限（24px四方）はどの大きさでもここが持つ
// （docs/modules/frontend/frontend-design-system.md「5-1. 押せる所とボタンの形」）。

/** 地図の右の列の縁。地図の色と3:1以上で見分けられる濃さにする（白い面は明るい地図に溶ける）。列の囲みとボタンが共有する。 */
export const mapCtrlEdge = "shadow-edge";

/**
 * 押せる所の土台。`Button`・`Toggle`・`ToggleGroup`・`Tabs`が共有する: 24px四方以上（WCAG 2.2 SC 2.5.8）・文字を縮めない・中の記号は字の1.2倍
 * （本文15pxで18px。Material 3 のボタンの記号と同じ大きさ。記号の大きさを画面で決めない）。大きさを呼び出し側に任せる型だけが
 * 記号を`[&_svg]:size-auto`（指定どおり）に戻す。
 */
export const pressable =
  "inline-flex min-h-6 min-w-6 shrink-0 cursor-pointer items-center whitespace-nowrap transition-colors disabled:cursor-default [&_svg]:size-[1.2em] [&_svg]:shrink-0";

export const buttonVariants = cva(
  cn(pressable, "justify-center gap-1 border font-normal leading-none disabled:opacity-50"),
  {
    variants: {
      variant: {
        /** 画面の主操作（ルート生成・保存）。 */
        primary:
          "border-accent bg-accent font-bold text-white hover:enabled:border-accent-strong hover:enabled:bg-accent-strong",
        secondary:
          "border-border-strong bg-surface text-foreground hover:enabled:border-accent data-[state=open]:border-accent data-[state=open]:text-accent-text",
        /** 枠の無い控えめな操作（閉じる・消す・戻る）。 */
        ghost:
          "border-transparent bg-transparent text-muted hover:enabled:text-foreground hover:enabled:bg-surface-hover",
        /** 枠の無い移る口（条件変更・＋経由地）。アクセントの文字だけで押せると分かるようにする。 */
        text: "border-transparent bg-transparent font-semibold text-accent-text hover:enabled:bg-surface-hover",
        /** 選ぶカードの並びの端に置く、並びへ足す口（候補の「追加」）。カードと同じ箱の形で、枠と淡いアクセントの地でカードと見分ける。 */
        soft: "border-accent bg-accent-bg font-semibold text-accent-text hover:enabled:ring-1 hover:enabled:ring-accent",
        danger: "border-danger bg-surface text-danger-text hover:enabled:bg-danger-muted",
        warning: "border-warning-strong bg-transparent text-warning-strong hover:enabled:bg-warning-soft",
        /** 値を1段ずつ動かす（−／＋、◀／▶）。隣の主役の入力より目立たせないよう枠線だけにする。 */
        stepper:
          "border-border bg-transparent font-semibold text-accent-text hover:enabled:border-accent disabled:text-muted",
        /** 地図の上に浮かせる操作。親が`pointer-events: none`で地図の操作を通すため自分だけ戻す。
         * `touch-action: none`は、2本指のピンチの片方がボタンに乗ったときにブラウザがページの
         * ジェスチャーとして扱い、地図のピンチが効かなくなるのを止める。タップの既定ハイライトは、端末によって
         * 消えるのが遅れ、押した後も枠が青く見えるため消す。縁は`mapCtrl`と同じく、地図の色と見分けられる濃さにする。 */
        float:
          "pointer-events-auto touch-none border-muted bg-surface text-foreground shadow-float [-webkit-tap-highlight-color:transparent] hover:enabled:border-accent",
        /** 地図右上の操作の列に並ぶボタン。寸法はglobals.cssの--map-ctrl-*（縦積みの位置計算と共有）。 */
        mapCtrl: `pointer-events-auto touch-none rounded-xs border-0 bg-surface text-foreground ${mapCtrlEdge} [&_svg]:size-(--map-ctrl-icon-size)`,
        /** メニューの1行（押すと1回動く。切り替えの行は`Toggle`の`menu`）。 */
        menu: "min-h-9 justify-start gap-2 border-0 bg-transparent text-left text-foreground hover:enabled:bg-surface-2",
        /** 見出し脇の(i)。開いている間はアクセント色。 */
        info: "border-0 bg-transparent text-muted aria-expanded:text-accent-text",
      },
      size: {
        /** 主役の操作（ルート生成・走行開始）。画面に1つだけ置く。見た目 40px で、押せる範囲は見えない縁で上下に広げる。 */
        lg: "text-heading relative min-h-10 rounded-sm px-4 after:absolute after:-inset-y-1 after:inset-x-0 after:content-['']",
        /** 文字のボタン（文字の左にアイコンを添えてよい）。 */
        md: "text-body min-h-9 rounded-sm px-3",
        /** 脇の操作と移る口（条件変更・標準に戻す・＋経由地）。枠を持たない`ghost`・`text`と組む。 */
        sm: "text-hint min-h-7 rounded-sm px-1.5",
        /** まとまりの行に添える操作（項目を選ぶ）。まとまりの名前より小さくする。 */
        xs: "text-caption min-h-7 rounded-sm px-1.5",
        /** 四角のアイコンボタン。誰でも分かる記号（閉じる・戻る・拡大縮小・現在地・その他・共有）だけに使い、名前は`aria-label`で渡す
         * （docs/modules/frontend/frontend-design-system.md「5-1. 押せる所とボタンの形」）。 */
        icon: "text-body size-9 rounded-sm",
        /** 脇の四角のアイコンボタン（⋮・ⓘ・行の中の操作）。 */
        iconSm: "text-body size-7 rounded-sm",
        /** 窓・小窓・案内を閉じる・戻る印（`ghost`と組む）。印は細い線なので、控えめな色にせず文字の色で描く。 */
        close: "size-8 rounded-sm text-foreground",
        /** 横に並べる操作で、アイコンの下に短い名前を書く（地図の小窓の「経由地」等）。高さはアイコンと名前の2段で決まる。
         * 帯が狭いときは縮み、名前を中で折り返す（折る所は名前の側が決める）。 */
        stacked: "text-caption shrink flex-col gap-0.5 rounded-sm px-1 py-0.5 text-center",
        /** 地図右上の列の1段。 */
        mapCtrl: "h-(--map-ctrl-button-size) w-(--map-ctrl-column-width) flex-col gap-0.5",
        /** 地図の上端に横に並べる入口（「情報」「負荷」）。アイコンの右に名前を書き、高さは地図右上の列の1段にそろえる。 */
        mapPill: "text-body min-h-(--map-ctrl-button-size) gap-1 rounded-sm px-2 py-1 font-bold [&_svg]:size-auto",
        /** 大きさを中身と呼び出し側に任せる（infoの(i)等）。余白は既定の0のまま。 */
        bare: "[&_svg]:size-auto",
      },
    },
    defaultVariants: {
      variant: "secondary",
      size: "md",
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
  return <span className="text-caption leading-none font-semibold">{children}</span>;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, type = "button", usage, ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(buttonVariants({ variant, size }), className)}
      data-usage={usage ?? undefined}
      {...(variant === "info" && { [NO_NAME_TOOLTIP_ATTRIBUTE]: "" })}
      {...props}
    />
  );
});

/** 置き場の左端に置く`text`の`sm`のボタンで、内の余白と透明な枠の分だけ左へ出し、文字の左端を置き場の端にそろえる。 */
export const EDGE_START = "-ml-1.75";
/** `EDGE_START`の右の端。 */
export const EDGE_END = "-mr-1.75";

/** 見出しや帯の左端の戻る口（戻る印と「候補」等）。文字だけの小さなボタンで、文字を左の端にそろえる。 */
export function BackButton({ children, className, ...props }: Omit<ButtonProps, "variant" | "size">) {
  return (
    <Button variant="text" size="sm" className={cn(EDGE_START, className)} {...props}>
      <BackMark />
      {children}
    </Button>
  );
}

/** 窓・小窓・案内を閉じる印のボタン。名前は`aria-label`で渡す。 */
export function CloseButton(props: Omit<ButtonProps, "variant" | "size" | "children">) {
  return (
    <Button variant="ghost" size="close" {...props}>
      <CloseMark />
    </Button>
  );
}
