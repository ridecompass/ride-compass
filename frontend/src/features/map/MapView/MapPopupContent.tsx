"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import type { CostPreference, PlaceCandidate } from "@/types/route";
import { BackToSegmentButton, FacilityRows, PopupHeader, PopupHeaderAction } from "@/components/MapPopup/MapPopupParts";
import { List } from "@/components/ui/List/List";
import { Button } from "@/components/ui/Button/Button";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import { ShowSectionOnMapIcon } from "@/components/ui/icons/lucideIcons";
import { textVariants } from "@/components/ui/Text/Text";
import { mapDisplay } from "@/types/generated/mapDisplay";
import { pointCandidate } from "@/lib/placeCandidate";
import { REGULATION_LAYERS } from "@/lib/mapDisplay/regulationLayers";
import type { RideConditions } from "@/features/map/regionApi";
import RoadInspectorPopup from "@/features/map/MapView/RoadInspectorPopup";
import type { MapPopup, Shape } from "@/features/map/MapView/useMapPopups";

export interface MapPopupContentProps {
  /** 地図に出している小窓。 */
  popup: MapPopup;
  /** 押した物の形（寄せる先）。形が無ければnull。 */
  shape: Shape | null;
  /** 選んでいる区間の中身（ページが描く）。出さなければnullで、区間の小窓を出さない。 */
  segmentDetail: ReactNode | null;
  rideConditions: RideConditions;
  costPreference: CostPreference;
  /** 走行中の現在地の道のり（km）。施設の位置をここから見た前後で言う。走っていない間はnull。 */
  travelledKm: number | null;
  /** 点の小窓から区間の中身へ戻る。 */
  onBackToSegment: () => void;
  /** 寄せるアイコンを押したとき。押した物の形へ地図を寄せる。 */
  onFocus: (shape: Shape) => void;
  /** 点の小窓の名前のある施設を、選んでいる地点として置く。 */
  onSpotPlace: (spot: PlaceCandidate) => void;
}

/**
 * 地図の小窓の中身: 押した物ごとの中身と「この地点を中心に表示」。寄せる操作の置き場は docs/modules/frontend/map-popups.md
 * 「地図を押したときと地図の小窓」の「小窓はいつも1つで、作りは同じ」。
 */
export default function MapPopupContent({
  popup,
  shape,
  segmentDetail,
  rideConditions,
  costPreference,
  travelledKm,
  onBackToSegment,
  onFocus,
  onSpotPlace,
}: MapPopupContentProps) {
  const t = useTranslations("map.popup");
  const focusInHeader = popup.kind === "segment";
  // 上の帯では虫眼鏡だけにする（名前は読み上げと長押しの説明が出す`aria-label`が持つ）——文字を並べると、上の帯の幅が小窓を押し広げる。
  const focus =
    shape !== null && shape.length > 0 ? (
      <Button
        variant="ghost"
        size={focusInHeader ? "iconSm" : "sm"}
        aria-label={t("focus")}
        usage={t("focusUsage")}
        onClick={() => onFocus(shape)}
      >
        <ShowSectionOnMapIcon />
        {!focusInHeader && t("focusShort")}
      </Button>
    ) : null;
  return (
    // 高さに上限を付け、あふれたら中でスクロールする——地図の上の枠は、中身が伸びても画面の外へ出てはいけない。縦をスクロールに
    // すると横も切り取られるので、端に接する見本の枠（箱の1px外に描く`ring`）が欠けないよう、四辺に1pxの余白を置く。
    <div className="text-body max-h-[min(24rem,50vh)] overflow-y-auto p-px">
      <PopupHeaderAction.Provider value={focusInHeader ? focus : null}>
        {popup.kind === "road" ? (
          <RoadInspectorPopup
            properties={popup.properties}
            tracks={popup.tracks}
            conditions={rideConditions}
            costPreference={costPreference}
          />
        ) : popup.kind === "segment" ? (
          segmentDetail
        ) : popup.kind === "regulation" ? (
          <RegulationContent layerId={popup.layerId} texts={popup.texts} />
        ) : (
          <PointContent popup={popup} travelledKm={travelledKm} onBack={onBackToSegment} onSpotPlace={onSpotPlace} />
        )}
      </PopupHeaderAction.Provider>
      {!focusInHeader && focus !== null && <div className="flex justify-end">{focus}</div>}
    </div>
  );
}

/** 規制の層`layerId`の小窓の中身: 層の名前（チップの名前と同じ）と、層の宣言の断りを開く(i)と、規制1件ずつの条件の文。 */
function RegulationContent({ layerId, texts }: { layerId: string; texts: readonly string[] }) {
  const label = mapDisplay.layers.find((layer) => layer.id === layerId)?.label ?? "";
  const notice = REGULATION_LAYERS.find((layer) => layer.id === layerId)?.tap?.notice;
  const t = useTranslations("map.popup");
  const tCommon = useTranslations("common");
  return (
    <div className="flex flex-col gap-1">
      <PopupHeader label={t("regulationHeader")}>
        <span className={textVariants({ variant: "heading" })}>{label}</span>
        {notice && <InfoPopover triggerAriaLabel={tCommon("infoOf", { name: label })}>{notice}</InfoPopover>}
      </PopupHeader>
      <List textRows>
        {texts.map((text) => (
          <li key={text}>{text}</li>
        ))}
      </List>
    </div>
  );
}

/** 点の中身: 施設の行と、名前のある施設の行ごとの「ここを地点にする」。区間を選んでいる間に開いたなら、上の帯に区間の中身へ
 * 戻る操作を置く。 */
function PointContent({
  popup,
  travelledKm,
  onBack,
  onSpotPlace,
}: {
  popup: Extract<MapPopup, { kind: "point" }>;
  travelledKm: number | null;
  onBack: () => void;
  onSpotPlace: (spot: PlaceCandidate) => void;
}) {
  const t = useTranslations("map.popup");
  return (
    <div className="flex flex-col gap-1">
      <PopupHeader label={t("pointHeader")}>
        {popup.segment !== null && <BackToSegmentButton onBack={onBack} />}
      </PopupHeader>
      <FacilityRows
        facilities={popup.facilities}
        travelledKm={travelledKm}
        rowAction={({ name, lngLat: [longitude, latitude] }) =>
          name === null ? null : (
            <Button
              variant="ghost"
              size="sm"
              usage={t("placeSpotUsage")}
              onClick={() => onSpotPlace(pointCandidate({ latitude, longitude }, name))}
            >
              {t("placeSpot")}
            </Button>
          )
        }
      />
    </div>
  );
}
