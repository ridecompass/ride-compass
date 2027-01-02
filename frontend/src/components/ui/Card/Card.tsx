import { cva, type VariantProps } from "class-variance-authority";
import { NOTICE_FACE } from "@/components/ui/Callout/Callout";
import { cn } from "@/lib/cn";

const WINDOW_LINES = "[--color-border:var(--color-window-border)]";

// ひとまとまりの面。並べ方（flex・gap）は呼び出し側が足す。
export const cardVariants = cva("rounded-md", {
  variants: {
    variant: {
      /** 地の色を1段変えて区切る。 */
      muted: "bg-surface-2 p-2",
      /** 枠線で区切る（管理画面のパネル・編集面）。 */
      outline: "border border-border-muted p-3",
      /** 地図の上に浮かせる面。 */
      float: "border border-border-strong bg-surface shadow-float",
      /** 地図の上の知らせ。部品（`float`）と面の色・左の帯で見分ける。 */
      notice: `border border-notice-border shadow-float ${NOTICE_FACE}`,
      /** 上に重ねる窓（確認の窓・結果の窓・浮いた板・押すと開く小窓）。部品（`float`）より一段違う面と強い影で前に出す。中の区切りの線は、
       * 部品の面の線の色だと窓の面に埋もれるので、窓の枠の色に替える。 */
      window: `border border-window-border bg-window shadow-window ${WINDOW_LINES}`,
      /** 地図の上に開く内訳。窓の面を、地図を覆いすぎないよう半透明にしてぼかす。 */
      glass: `border border-window-border bg-window/78 shadow-window backdrop-blur-sm ${WINDOW_LINES}`,
    },
  },
  defaultVariants: { variant: "muted" },
});

interface CardProps extends React.HTMLAttributes<HTMLDivElement>, VariantProps<typeof cardVariants> {}

export function Card({ className, variant, ...props }: CardProps) {
  return <div className={cn(cardVariants({ variant }), className)} {...props} />;
}
