"use client";

import { useTranslations } from "next-intl";

import { Callout } from "@/components/ui/Callout/Callout";
import { DialogContent, DialogDescription, DialogRoot } from "@/components/ui/Dialog/Dialog";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import type { GenerationNotice as Notice } from "@/features/route/useRouteGeneration";

interface GenerationNoticeProps {
  /** 出す案内。nullなら窓を閉じる。 */
  notice: Notice | null;
  /** 前の候補が残っているか。残っていれば（失敗・候補0件のどちらでも）作り直せなかったことを見出しで言う——候補だけが並ぶと、作り直せたように見える。 */
  hasRoutes: boolean;
  /** ✕・Esc・外側の押下のどれで閉じても呼ばれる。 */
  onClose: () => void;
}

// 押した「生成」・「＋ 追加」が候補を出せなかった理由（失敗・候補0件の理由）を、パネルの外の窓で知らせる——パネルの中に
// 出すと設定の本文を押し下げ、補足の文では見落とす。生成を待つ間に開いた地点の小窓・検索の画面の後ろに隠れないよう、前面の層に出す。
// 候補0件の理由と失敗は色で分ける（空と失敗を混ぜない）。
export default function GenerationNotice({ notice, hasRoutes, onClose }: GenerationNoticeProps) {
  const t = useTranslations();
  return (
    <DialogRoot
      open={notice !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {notice && (
        <DialogContent title={t(`route.generation.noticeTitle.${noticeTitle(notice, hasRoutes)}`)} layer="confirm">
          <DialogDescription asChild>
            <Callout tone={notice.kind === "failed" ? "danger" : "warning"}>
              <GuideText text={notice.message} />
            </Callout>
          </DialogDescription>
        </DialogContent>
      )}
    </DialogRoot>
  );
}

function noticeTitle(notice: Notice, hasRoutes: boolean): "empty" | "remade" | "failed" | "moreEmpty" | "moreFailed" {
  if (notice.more) return notice.kind === "failed" ? "moreFailed" : "moreEmpty";
  if (hasRoutes) return "remade";
  return notice.kind;
}
