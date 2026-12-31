"use client";

import Disclosure, { DisclosureChevron } from "@/components/Disclosure/Disclosure";
import { useTranslations } from "next-intl";
import { useMemo, useState, type ReactNode } from "react";

import type { Coordinates, PinRole, SpotPlacement, SpotState } from "@/types/route";
import { PinMark } from "@/components/PinMark/PinMark";
import { ExternalLinkIcon, SavedPlaceIcon, SavePlaceIcon } from "@/components/ui/icons/lucideIcons";
import {
  BackToSegmentButton,
  useFacilityLink,
  PopupHeader,
  PopupHeaderAction,
  PopupTab,
} from "@/components/MapPopup/MapPopupParts";
import { facilityPosition, type Facility } from "@/components/MapPopup/facilityRows";
import { PointIconSwatch } from "@/components/PointIconSwatch/PointIconSwatch";
import { List } from "@/components/ui/List/List";
import { Button } from "@/components/ui/Button/Button";
import { ShowSectionOnMapIcon } from "@/components/ui/icons/lucideIcons";
import { textVariants } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";
import RoadInspectorPopup, { type RoadSectionView } from "@/features/map/MapView/RoadInspectorPopup";
import type { MapPopup, Shape } from "@/features/map/MapView/useMapPopups";

export interface MapPopupContentProps {
  /** 地図に出している小窓。 */
  popup: MapPopup;
  /** 押した物の形（寄せる先）。形が無ければnull。 */
  shape: Shape | null;
  /** 選んでいる区間の中身（ページが描く）。出さなければnullで、区間の小窓を出さない。 */
  segmentDetail: ReactNode | null;
  /** 押した道の事実を描く（ページが描く）。 */
  roadSection: RoadSectionView;
  /** 押した所の題（ピンなら置いた地点の名前、ほかは辺り）を引いて描く（ページが描く）。 */
  spotArea: SpotAreaView;
  /** 走行中の現在地の道のり（km）。施設の位置をここから見た前後で言う。走っていない間はnull。 */
  travelledKm: number | null;
  /** 点の小窓から区間の中身へ戻る。 */
  onBackToSegment: () => void;
  /** 寄せるアイコンを押したとき。押した物の形へ地図を寄せる。 */
  onFocus: (shape: Shape) => void;
  /** 小窓のボタンで、押した所を出発地・経由地・目的地に置く・保存する。`name`は置く地点の名前。 */
  onSpotPlace: (at: Coordinates, name: string | null, as: SpotPlacement) => void;
  /** 押した所`at`の、小窓のボタンが要る状態（保存しているか・経由地をまだ足せないか）。 */
  spotState: (at: Coordinates) => SpotState;
  /** 小窓から出発地・経由地・目的地に置けるか（地図のピンを出している間）。置けない間は、区間の小窓は置く・保存を出さず、
   * ほかの小窓は保存だけを出す。 */
  placing: boolean;
  /** 区間・道の小窓のタブの選び（どの小窓も同じタブで開く）。 */
  tab: string;
  /** 利用者がタブを選び直したとき。 */
  onTabChange: (tab: string) => void;
}

/**
 * 地図の小窓の中身: 押した物ごとの中身と「地図をこの場所へ移動」。寄せる操作の置き場は docs/modules/frontend/map-popups.md
 * 「地図を押したときと地図の小窓」の「小窓はいつも1つで、作りは同じ」。
 */
export default function MapPopupContent({
  popup,
  shape,
  segmentDetail,
  roadSection,
  spotArea,
  travelledKm,
  onBackToSegment,
  onFocus,
  onSpotPlace,
  spotState,
  placing,
  tab,
  onTabChange,
}: MapPopupContentProps) {
  const t = useTranslations("map.popup");
  // 置く・保存のボタンは、どの小窓でも同じ置き方・保存の口を持つ。
  const spot = { onSpotPlace, spotState, placing };
  const tabs = useMemo(() => ({ tab, onTabChange }), [tab, onTabChange]);
  // 上の帯では虫眼鏡だけにする（名前は読み上げと長押しの説明が出す`aria-label`が持つ）——文字を並べると、上の帯の幅が小窓を押し広げる。
  const focus =
    shape !== null && shape.length > 0 ? (
      <Button
        variant="ghost"
        size="iconSm"
        aria-label={t("focus")}
        usage={t("focusUsage")}
        onClick={() => onFocus(shape)}
      >
        <ShowSectionOnMapIcon />
      </Button>
    ) : null;
  return (
    // 高さに上限を付け、あふれたら中でスクロールする——地図の上の枠は、中身が伸びても画面の外へ出てはいけない。縦をスクロールに
    // すると横も切り取られるので、端に接する見本の枠（箱の1px外に描く`ring`）が欠けないよう、四辺に1pxの余白を置く。
    <div className="text-body max-h-[min(24rem,50vh)] overflow-y-auto p-px">
      <PopupHeaderAction.Provider value={focus}>
        <PopupTab.Provider value={tabs}>
          {popup.kind === "road" ? (
            <RoadInspectorPopup properties={popup.properties} tracks={popup.tracks} section={roadSection} />
          ) : popup.kind === "segment" ? (
            <div className="flex flex-col gap-1.5">
              {segmentDetail}
              {/* 区間はルートの一部なので、置く所が要る間（ルートを作る前）だけ置く・保存を出す。 */}
              {placing && (
                <SpotActions
                  at={{ latitude: popup.segment.latitude, longitude: popup.segment.longitude }}
                  name={null}
                  {...spot}
                />
              )}
            </div>
          ) : popup.kind === "spot" ? (
            spotArea({ latitude: popup.lngLat[1], longitude: popup.lngLat[0] }, (title) => (
              <SpotContent at={popup.lngLat} title={title} spot={spot} />
            ))
          ) : (
            <PointContent
              key={popup.facilities.map(({ key }) => key).join("\n")}
              popup={popup}
              travelledKm={travelledKm}
              onBack={onBackToSegment}
              spot={spot}
            />
          )}
        </PopupTab.Provider>
      </PopupHeaderAction.Provider>
    </div>
  );
}

/** 点の中身。上の帯に地図と同じ印と区分、その下に名前のある点の一覧（行を押すとその点を選ぶ。点が1つなら初めから選んでいる）と
 * 名前を並べなかった残りの数、選んだ点を置く・保存するボタン、畳んだ元データの鍵（選んだ点が1か所のときだけ）。地点の情報（一覧・位置・数）は、名前を持ちうる点の層だけが
 * 見せる。区間を選んでいる間に開いたなら、上の帯に区間の中身へ戻る操作を置く。 */
function PointContent({
  popup,
  travelledKm,
  onBack,
  spot,
}: {
  popup: Extract<MapPopup, { kind: "point" }>;
  travelledKm: number | null;
  onBack: () => void;
  spot: SpotHandlers;
}) {
  const t = useTranslations("map.popup");
  const tCommon = useTranslations("common.mapPopup");
  const { facilities } = popup;
  // 一覧に並べるのは、地点の情報を見せる層の点だけ（重なった事故・信号等は並べない）。
  const listed = facilities.filter(({ informative }) => informative);
  const named = listed.filter(({ name }) => name !== null);
  const [chosenKey, setChosenKey] = useState(named.length === 1 ? named[0].key : null);
  // 置く点: 名前のある点があれば選んだ点（選ぶまで置けない）、無ければ押した所の先頭の点（重なった点は同じ所にある）。
  const chosen = named.find(({ key }) => key === chosenKey) ?? (named.length === 0 ? facilities[0] : null);
  const kinds = [...new Set(listed.map(({ kindLabel }) => kindLabel))];
  const positionOf = (facility: Facility) => [
    ...(facility.km !== null && travelledKm !== null ? [facilityPosition(facility.km, travelledKm)] : []),
    ...(facility.offsetM !== null ? [tCommon("offRoadShort", { meters: String(Math.round(facility.offsetM)) })] : []),
  ];
  const separator = useTranslations("common")("listSeparator");
  // 名前の無い点の行に添える語。種類は上の帯と同じなら書かず、添える語が無ければ行を出さない（上の帯が種類を言う）。
  // 束ねた点の残りは、名前を並べた行の「ほか」の数として言い、位置を添えない（残りは升の中に散らばり、行の位置は代表点のもの）。
  const unnamedLine = (facility: Facility) =>
    [
      ...(kinds.length > 1 ? [facility.kindLabel] : []),
      ...(facility.rest
        ? [tCommon("facilityRest", { count: facility.count })]
        : [
            ...(facility.count > 1 ? [tCommon("facilityCount", { count: String(facility.count) })] : []),
            ...positionOf(facility),
          ]),
    ].join(separator);
  const rows = listed.filter((facility) => facility.name !== null || unnamedLine(facility).length > 0);
  const hint = textVariants({ variant: "hint" });
  const sourceKey = chosen?.sourceKey ?? null;
  return (
    <div className="flex w-max max-w-68 flex-col gap-1.5">
      <PopupHeader label={t("pointHeader")}>
        {popup.segment !== null && <BackToSegmentButton onBack={onBack} />}
        {listed.length > 0 && (
          <>
            <span className="inline-flex flex-none">
              <PointIconSwatch color={listed[0].color} glyph={listed[0].glyph} />
            </span>
            <span className={textVariants({ variant: "heading" })}>{kinds.join(separator)}</span>
          </>
        )}
      </PopupHeader>
      {rows.length > 0 && (
        <List className="tabular-nums">
          {rows.map((facility) =>
            facility.name !== null ? (
              <li key={facility.key} className="flex flex-col">
                <span className="flex items-center gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-pressed={facility.key === chosen?.key}
                    className="min-w-0 flex-1 justify-start text-left whitespace-normal text-foreground aria-pressed:bg-accent-soft aria-pressed:font-bold"
                    usage={t("chooseFacilityUsage")}
                    onClick={() => setChosenKey(facility.key)}
                  >
                    <span className="min-w-0 break-keep wrap-anywhere">{facility.name}</span>
                  </Button>
                  <FacilityLinkIcon name={facility.name} lngLat={facility.lngLat} />
                </span>
                {positionOf(facility).length > 0 && (
                  <span className={cn(hint, "px-1.5")}>{positionOf(facility).join(separator)}</span>
                )}
              </li>
            ) : (
              <li key={facility.key} className={cn(hint, "px-1.5")}>
                {unnamedLine(facility)}
              </li>
            ),
          )}
        </List>
      )}
      <SpotActions at={chosen === null ? null : atOf(chosen)} name={chosen?.name ?? null} {...spot} />
      {sourceKey !== null && (
        <Disclosure
          className="border-t border-border pt-1"
          triggerClassName={cn(hint, "group flex items-center gap-1")}
          usage={t("sourceKeyUsage")}
          heading={null}
          summary={
            <>
              <DisclosureChevron />
              {t("sourceKey")}
            </>
          }
        >
          <p className="m-0 font-mono text-caption wrap-anywhere">{sourceKey}</p>
        </Disclosure>
      )}
    </div>
  );
}

/** 点の位置。 */
function atOf({ lngLat: [longitude, latitude] }: Facility): Coordinates {
  return { latitude, longitude };
}

/** 押した所（何も無い所・道・ピン）の中身: 上の帯に題（引けるまで・引けなければ「地図で指定した地点」）と、置く・保存するボタン。 */
function SpotContent({
  at: [longitude, latitude],
  title,
  spot,
}: {
  at: [number, number];
  title: string | null;
  spot: SpotHandlers;
}) {
  const t = useTranslations("map.popup");
  const tRoute = useTranslations("route.points");
  return (
    <div className="flex w-max max-w-68 flex-col gap-1.5">
      <PopupHeader label={t("pointHeader")}>
        <span className={cn(textVariants({ variant: "heading" }), "break-keep wrap-anywhere")}>
          {title ?? tRoute("mapPlaced")}
        </span>
      </PopupHeader>
      <SpotActions at={{ latitude, longitude }} name={title} {...spot} />
    </div>
  );
}

/** 押した所を出発地・経由地・目的地に置く・保存するボタン（置けない間は保存だけ）。置く所が決まるまで（`at`が null）は押せない形で
 * 出し、選んだときに小窓の幅と高さが動かないようにする。`name`は置く・保存する地点の名前（無ければ null）。 */
function SpotActions({
  at,
  name,
  onSpotPlace,
  spotState,
  placing,
}: SpotHandlers & {
  at: Coordinates | null;
  name: string | null;
}) {
  const t = useTranslations("map.popup");
  const tRoute = useTranslations("route.pointList");
  const { saved, waypointsFull } = at === null ? { saved: false, waypointsFull: false } : spotState(at);
  const roles: { as: PinRole; label: string }[] = [
    { as: "origin", label: t("spotOrigin") },
    { as: "waypoint", label: t("spotWaypoint") },
    { as: "destination", label: t("spotDestination") },
  ];
  return (
    <div role="group" aria-label={t("spotActions")} className={placing ? "grid grid-cols-4 gap-1" : "flex"}>
      {placing &&
        roles.map(({ as, label }) => (
          <Button
            key={as}
            variant="secondary"
            size="stacked"
            disabled={at === null || (as === "waypoint" && waypointsFull)}
            usage={as === "waypoint" && waypointsFull ? tRoute("waypointsFull") : t("spotUsage", { role: label })}
            onClick={() => at !== null && onSpotPlace(at, name, as)}
          >
            {/* 印は読み上げない（経由地の印の「+」がボタンの名前に混ざる）。 */}
            <span aria-hidden="true" className="contents">
              <PinMark role={as} label="+" size={16} />
            </span>
            {label}
          </Button>
        ))}
      <Button
        variant="secondary"
        size={placing ? "stacked" : "sm"}
        className={placing ? undefined : "gap-1"}
        disabled={at === null}
        aria-pressed={saved}
        usage={t("spotSaveUsage", { saved: String(saved) })}
        onClick={() => at !== null && onSpotPlace(at, name, "save")}
      >
        {saved ? <SavedPlaceIcon /> : <SavePlaceIcon />}
        {t("spotSave")}
      </Button>
    </div>
  );
}

/** 置く・保存するボタンの口（`MapPopupContentProps`の同じ名前のもの）。 */
type SpotHandlers = Pick<MapPopupContentProps, "onSpotPlace" | "spotState" | "placing">;

/** 押した所の題（引いている間・引けなければ null）を引き、`render`へ渡して描く口（ページが渡す）。 */
export type SpotAreaView = (at: Coordinates, render: (title: string | null) => ReactNode) => ReactNode;

/** 名前の横に添える、外の地図（Google マップ）で店を開く印。リンクが引けるまで・引けなければ出さない。 */
function FacilityLinkIcon({ name, lngLat }: { name: string; lngLat: readonly [number, number] }) {
  const tCommon = useTranslations("common.mapPopup");
  const url = useFacilityLink(name, lngLat);
  if (url == null) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={tCommon("openOutside")}
      data-usage={tCommon("facilityLinkUsage")}
      className="inline-flex flex-none p-1 text-accent-text"
    >
      <ExternalLinkIcon size={14} />
    </a>
  );
}
