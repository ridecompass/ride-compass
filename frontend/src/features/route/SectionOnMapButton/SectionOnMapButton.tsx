"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/Button/Button";
import { ShowSectionOnMapIcon } from "@/components/ui/icons/lucideIcons";

/** 「区間へ移動」。区間を選んでも地図は動かないので、地図を区間へ寄せるのは押したときだけ。 */
export interface SectionOnMap {
  /** 選んだ区間が地図の見えている所の外にあるか。外ならボタンを色で目立たせる（地図に線と印が見えない理由の代わりに、次に押すものを見せる）。 */
  readonly outside: boolean;
  readonly onShow: () => void;
}

export function SectionOnMapButton({ onMap }: { onMap: SectionOnMap }) {
  const t = useTranslations("route.segment");
  return (
    // 区間が地図の外にあるときだけ塗って目立たせる。
    <Button
      variant={onMap.outside ? "primary" : "float"}
      size="sm"
      className="shadow-none"
      aria-label={t("showOnMap")}
      aria-description={onMap.outside ? t("outsideMap") : undefined}
      usage={t("showOnMapUsage")}
      onClick={onMap.onShow}
    >
      <ShowSectionOnMapIcon />
      {t("showOnMapLabel")}
    </Button>
  );
}
