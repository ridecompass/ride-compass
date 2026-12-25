"use client";

// 地図の小窓（点の吹き出し・道の小窓・区間の小窓）を組む部品。どの小窓も「上の帯」と塊だけで組む
// ——小窓ごとに別の組み方をすると、同じ値が小窓によって違う形に見える。

import { useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { createContext, useContext, type ReactNode } from "react";

import { BackButton } from "@/components/ui/Button/Button";
import { getQueryClient } from "@/lib/queryClient";
import { placeLinkQuery } from "@/services/placeLinkApi";

/** 小窓をつまんでずらす所（上の帯）の印。 */
export const POPUP_HANDLE_ATTRIBUTE = "data-popup-handle";

/** 上の帯の右端（×の左）に置く、小窓の器の操作。器が渡し、中身ごとの上の帯は受け取らない。 */
export const PopupHeaderAction = createContext<ReactNode>(null);

/** 小窓の中身が地図に出す番号の印: 番号・地点と、地図に添える向き（北から時計回りの度。着く・走れる向きと、曲がってはいけない
 * 出る向き。無ければ null）。 */
export interface PopupMapMark {
  readonly number: number;
  readonly latitude: number;
  readonly longitude: number;
  readonly bearingDeg: number | null;
  readonly exitBearingDeg: number | null;
}

/** 地図に番号の印を出すタブ（区間・道の小窓の「規制」）。このタブを見せている間、地図はその規制の番号の印と出典を出す。 */
export const REGULATION_TAB = "regulation";

/** 小窓のタブの選び（どの小窓も同じタブで開く）と、利用者が選び直す口。持ち主は地図の小窓の状態で、器の外では選び直せない。 */
export const PopupTab = createContext<{ tab: string; onTabChange: (tab: string) => void }>({
  tab: "road",
  onTabChange: () => {},
});

/** 小窓の行の頭と地図の印に付ける同じ番号。 */
export function PopupMarkNumber({ number }: { number: number }) {
  return (
    <span
      aria-hidden="true"
      className="text-caption inline-flex size-5 flex-none items-center justify-center rounded-full bg-warning-strong font-bold text-background"
    >
      {number}
    </span>
  );
}

/**
 * 小窓の上の帯。つまんで小窓をずらす所で、触れても中身をスクロールせず文字を選ばない。右端に器の共通の操作を置き、
 * 小窓の器の右上に重なる×（28px四方）の幅だけ空ける。中身を流しても器の上端に留まり、流れた中身の上に重なって隠す（留まる位置は
 * 流れる器の余白の内側になるので、器の余白（1px）の分だけ上へずらし、そこに流れた中身をのぞかせない）。
 */
export function PopupHeader({ label, children }: { label: string; children: ReactNode }) {
  const action = useContext(PopupHeaderAction);
  return (
    <div
      role="group"
      aria-label={label}
      {...{ [POPUP_HANDLE_ATTRIBUTE]: "" }}
      className="text-body sticky -top-px z-1 flex min-h-7 min-w-0 cursor-grab touch-none items-center gap-1.5 bg-surface pr-7 tabular-nums select-none"
    >
      {children}
      {action !== null && <span className="ml-auto flex flex-none">{action}</span>}
    </div>
  );
}

/** 上の帯の左の「区間」へ戻る操作。押すと区間の小窓へ戻る。 */
export function BackToSegmentButton({ onBack }: { onBack: () => void }) {
  const t = useTranslations("common.mapPopup");
  return (
    <BackButton className="flex-none" onClick={onBack} usage={t("backToSegmentUsage")}>
      {t("backToSegment")}
    </BackButton>
  );
}

/** 施設を外の地図（Google マップ）で開くリンク。名前と点の位置で、点が出たときに引く（押してから引くと iPhone の Safari が
 * 新しい窓を止める）。引けるまで・引けなければ null。 */
export function useFacilityLink(name: string, lngLat: readonly [number, number]): string | null | undefined {
  return useQuery(placeLinkQuery(name, lngLat), getQueryClient()).data;
}
