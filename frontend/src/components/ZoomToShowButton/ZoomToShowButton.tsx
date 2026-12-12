"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { Button } from "@/components/ui/Button/Button";
import { ConfirmDialog } from "@/components/ui/Dialog/Dialog";
import { ZoomRequiredIcon } from "@/components/ui/icons/lucideIcons";

/**
 * 今の拡大率では地図に描かないものの、チェックの代わりに置く拡大の印。押すと拡大するかを確かめ、「拡大」を選んだときだけ`onPress`で
 * 描ける拡大率まで地図を拡大する（押し間違えで地図が勝手に寄ると、見ていた所を見失う）。
 * 読み上げの名前は「拡大して表示」で、何を表示するか（`target`。行の名前）を説明に渡す。`inline`は行の名前の前に添える小さな印
 * （押せる所は24px四方）で、無ければチェックと同じ四方の広さを持つ。
 */
export function ZoomToShowButton({
  target,
  onPress,
  inline = false,
}: {
  target: string;
  onPress: () => void;
  inline?: boolean;
}) {
  const t = useTranslations("map");
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        size={inline ? "bare" : "icon"}
        aria-label={t("zoomToShow.label")}
        aria-description={target}
        usage={t("zoomToShow.usage")}
        aria-haspopup="dialog"
        aria-expanded={confirming}
        onClick={() => setConfirming(true)}
      >
        <ZoomRequiredIcon size={inline ? 16 : 18} />
      </Button>
      <ConfirmDialog
        open={confirming}
        title={t("zoomToShow.confirmTitle", { target })}
        confirmLabel={t("navigation.zoomIn")}
        confirmVariant="primary"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          onPress();
        }}
      />
    </>
  );
}
