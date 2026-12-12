"use client";

import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/Button/Button";
import { ZoomRequiredIcon } from "@/components/ui/icons/lucideIcons";

/**
 * 今の拡大率では地図に描かないものの、チェックの代わりに置く拡大の印。押すと`onPress`で描ける拡大率まで地図を拡大する。
 * 読み上げの名前は「拡大して表示」で、何を表示するか（`target`。行の名前）を説明に渡す。チェックと同じ四方の広さを持つ。
 */
export function ZoomToShowButton({ target, onPress }: { target: string; onPress: () => void }) {
  const t = useTranslations("map.zoomToShow");
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={t("label")}
      aria-description={target}
      usage={t("usage")}
      onClick={onPress}
    >
      <ZoomRequiredIcon size={18} />
    </Button>
  );
}
