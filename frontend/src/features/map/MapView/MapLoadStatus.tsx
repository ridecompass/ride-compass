"use client";

import { useTranslations } from "next-intl";

import { MapLoadingBadge } from "@/components/BaseMap/MapLoadingBadge";
import { Callout } from "@/components/ui/Callout/Callout";

/** 基礎地図が描けるまでの札と、スタイルが取れず地図が白紙のまま止まったときの案内。 */
export default function MapLoadStatus({ loading, failed }: { loading: boolean; failed: boolean }) {
  const t = useTranslations("map.load");
  return (
    <>
      {loading && <MapLoadingBadge />}
      {failed && (
        // 押せない表示なので地図へタッチを素通しする（ピンチの片方の指が乗るとページ全体のズームに化ける）。
        <Callout
          role="alert"
          tone="danger"
          className="pointer-events-none absolute top-4 left-1/2 z-10 -translate-x-1/2 px-4 shadow-float"
        >
          {t("failed")}
        </Callout>
      )}
    </>
  );
}
