"use client";

// 地図の小窓（点の吹き出し・道の小窓・区間の小窓）を組む部品。どの小窓も「上の帯」と塊（負荷の塊・施設の行）だけで組む
// ——小窓ごとに別の組み方をすると、同じ値が小窓によって違う形に見える。

import { useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { createContext, useContext, type ReactNode } from "react";

import { PointIconSwatch } from "@/components/PointIconSwatch/PointIconSwatch";
import { List } from "@/components/ui/List/List";
import { BackButton } from "@/components/ui/Button/Button";
import { OffRoadDistanceIcon, SelectedSpotIcon } from "@/components/ui/icons/lucideIcons";
import { textVariants } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";
import type { PointGlyph } from "@/lib/mapDisplay/legendFilter";
import { getQueryClient } from "@/lib/queryClient";
import { placeLinkQuery } from "@/services/placeLinkApi";

import { facilityPosition, type Facility } from "./facilityRows";

const hintClass = cn(textVariants({ variant: "hint" }), "m-0");

/** 小窓をつまんでずらす所（上の帯）の印。 */
export const POPUP_HANDLE_ATTRIBUTE = "data-popup-handle";

/** 上の帯の右端（×の左）に置く、小窓の器の操作。器が渡し、中身ごとの上の帯は受け取らない。 */
export const PopupHeaderAction = createContext<ReactNode>(null);

/**
 * 小窓の上の帯。つまんで小窓をずらす所で、触れても中身をスクロールせず文字を選ばない。右端に器の共通の操作を置き、
 * 小窓の器の右上に重なる×（28px四方）の幅だけ空ける。
 */
export function PopupHeader({ label, children }: { label: string; children: ReactNode }) {
  const action = useContext(PopupHeaderAction);
  return (
    <div
      role="group"
      aria-label={label}
      {...{ [POPUP_HANDLE_ATTRIBUTE]: "" }}
      className="text-body flex min-h-7 min-w-0 cursor-grab touch-none items-center gap-1.5 pr-7 tabular-nums select-none"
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

/** 地図の印と同じ見本。区分の名前は、読み上げとマウスを重ねたときの題（`title`）が持つ。 */
function KindSwatch({ color, glyph, label }: { color: string; glyph: PointGlyph; label: string }) {
  return (
    <span role="img" aria-label={label} title={label} className="inline-flex flex-none items-center">
      <PointIconSwatch color={color} glyph={glyph} />
    </span>
  );
}

/** アイコンと値の小さな組。何の値かは、読み上げとマウスを重ねたときの題（`title`）が持つ。 */
function IconValue({ icon, label, value }: { icon: ReactNode; label: string; value: string }) {
  return (
    <span title={label} className={cn(hintClass, "inline-flex flex-none items-center gap-0.5 whitespace-nowrap")}>
      <span aria-hidden="true" className="inline-flex">
        {icon}
      </span>
      <span className="sr-only">{label} </span>
      {value}
    </span>
  );
}

/** 施設の名前。外の地図（Google マップ）の店のページを開くリンクにする。閉店にデータが追いついていないことがあるので、
 * 営業を外で確かめられるようにする。リンクは行が出たときに引き、引けるまで・引けない・点の所在が分からずリンクが無いときは
 * 名前だけを出す。 */
function FacilityName({ name, lngLat }: { name: string; lngLat: readonly [number, number] }) {
  const t = useTranslations("common.mapPopup");
  const { data: url } = useQuery(placeLinkQuery(name, lngLat), getQueryClient());
  if (url == null) return name;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      data-usage={t("facilityLinkUsage")}
      className="text-foreground underline"
    >
      {name}
    </a>
  );
}

/** 施設を1つ1行で並べる。左から地図の印の見本・名前（名前のある施設は外の地図で探すリンク）・走行中の現在地から見たルートの前後・
 * 道からの距離。長い名前は名前の列の中で折り返す（値の位置は動かない）。走っていない間（`travelledKm`が無い）は前後を出さない。 */
export function FacilityRows({
  facilities,
  travelledKm,
  rowAction,
}: {
  facilities: readonly Facility[];
  travelledKm: number | null;
  /** 行の右端に置く操作。置かない行は null。 */
  rowAction?: (facility: Facility) => ReactNode;
}) {
  const t = useTranslations("common.mapPopup");
  return (
    <List textRows className="tabular-nums">
      {facilities.map((facility) => (
        <li key={facility.key} className="flex items-center gap-1.5">
          <KindSwatch color={facility.color} glyph={facility.glyph} label={facility.kindLabel} />
          {/* 名前は空白（「吉野家 ボートレース戸田店」の間）で折り、語の途中では1語が行に収まらないときだけ折る。 */}
          <span className="min-w-0 flex-1 break-keep wrap-anywhere">
            {facility.name !== null ? (
              <FacilityName name={facility.name} lngLat={facility.lngLat} />
            ) : (
              facility.kindLabel
            )}
            {facility.facts.map((fact) => (
              <span key={fact} className={cn(hintClass, "ml-1.5 whitespace-nowrap")}>
                {fact}
              </span>
            ))}
          </span>
          {facility.km !== null && travelledKm !== null && (
            <IconValue
              icon={<SelectedSpotIcon size={13} />}
              label={t("fromHere")}
              value={facilityPosition(facility.km, travelledKm)}
            />
          )}
          {facility.offsetM !== null && (
            <IconValue
              icon={<OffRoadDistanceIcon size={13} />}
              label={t("offRoad")}
              value={t("meters", { meters: String(Math.round(facility.offsetM)) })}
            />
          )}
          {rowAction?.(facility)}
        </li>
      ))}
    </List>
  );
}
