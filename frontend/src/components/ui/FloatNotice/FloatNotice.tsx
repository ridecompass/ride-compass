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
    <div className={cn(cardVariants({ variant: "float" }), "pointer-events-auto flex items-start gap-1", className)}>
      <p role={tone === "error" ? "alert" : "status"} className={textVariants({ variant: tone })}>
        <GuideText text={text} />
      </p>
      <CloseButton usage={t("notice.closeUsage")} onClick={onClose} aria-label={t("close")} className="flex-none" />
    </div>
  );
}
