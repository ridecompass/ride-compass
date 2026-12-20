import { cva, type VariantProps } from "class-variance-authority";
import { useTranslations } from "next-intl";

import { CloseButton } from "@/components/ui/Button/Button";
import { cardVariants } from "@/components/ui/Card/Card";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import { textVariants } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";

/**
 * 地図のボタンの横に浮かべる知らせ（改行で行を分ける）。時間では消えず、×で閉じる（元が無くなったら呼ぶ側が出すのをやめる）。
 * 失敗の文は`alert`、注意は`status`で読み上げる。
 */
export function FloatNotice({
  text,
  tone,
  onClose,
  className,
}: {
  text: string;
  tone: "error" | "hint";
  onClose: () => void;
  /** 置き場（大きさと位置）。 */
  className?: string;
}) {
  const t = useTranslations("common");
  return (
    <div className={cn(cardVariants({ variant: "notice" }), "pointer-events-auto flex items-start gap-1", className)}>
      <p role={tone === "error" ? "alert" : "status"} className={textVariants({ variant: tone })}>
        <GuideText text={text} />
      </p>
      <CloseButton usage={t("notice.closeUsage")} onClick={onClose} aria-label={t("close")} className="flex-none" />
    </div>
  );
}

const floatBarVariants = cva(
  "text-body pointer-events-auto flex max-w-[calc(100cqw-1.5rem-var(--map-ctrl-margin)-var(--map-ctrl-column-width))] items-center gap-2 rounded-lg",
  {
    variants: {
      /** 左端に置くもの。操作（押せる印・ボタン）なら周りを広く、名前の文字なら上下を詰めて文字の左だけ空ける。 */
      lead: { control: "p-3", label: "py-1 pr-1 pl-3" },
    },
  },
);

/**
 * 地図の左上の列に積む、名前の付いた操作の帯。中身の幅にし、右の操作の列の手前までに収める（入らない狭い画面では、中身が
 * 折り返して帯に収まる）。
 */
export function FloatBar({
  label,
  lead,
  children,
}: { label: string; children: React.ReactNode } & Required<VariantProps<typeof floatBarVariants>>) {
  return (
    <div role="group" aria-label={label} className={cn(cardVariants({ variant: "float" }), floatBarVariants({ lead }))}>
      {children}
    </div>
  );
}
