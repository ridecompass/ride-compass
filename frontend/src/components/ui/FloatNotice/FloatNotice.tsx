import { useTranslations } from "next-intl";

import { CloseButton } from "@/components/ui/Button/Button";
import { calloutVariants } from "@/components/ui/Callout/Callout";
import { cardVariants } from "@/components/ui/Card/Card";
import { GuideText } from "@/components/ui/GuideText/GuideText";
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
    <div
      className={cn(
        tone === "error" ? calloutVariants({ tone: "danger" }) : cardVariants({ variant: "notice" }),
        "shadow-float pointer-events-auto flex items-start gap-1",
        className,
      )}
    >
      <p role={tone === "error" ? "alert" : "status"} className="text-body">
        <GuideText text={text} />
      </p>
      <CloseButton usage={t("notice.closeUsage")} onClick={onClose} aria-label={t("close")} className="flex-none" />
    </div>
  );
}

/**
 * 地図の左上の列に積む、名前の付いた操作の帯。中身の幅にし、右の操作の列の手前までに収める（入らない狭い画面では、中身が
 * 折り返して帯に収まる）。
 */
export function FloatBar({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        cardVariants({ variant: "float" }),
        "text-body pointer-events-auto flex max-w-[calc(100cqw-1.5rem-var(--map-ctrl-margin)-var(--map-ctrl-column-width))] items-center gap-2 rounded-lg p-3",
      )}
    >
      {children}
    </div>
  );
}
