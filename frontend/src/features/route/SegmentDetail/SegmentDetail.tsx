"use client";

import { useTranslations } from "next-intl";
import { useContext, useMemo, type ReactNode } from "react";
import { PopupHeader, PopupTab, REGULATION_TAB } from "@/components/MapPopup/MapPopupParts";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/Tabs/Tabs";
import { textVariants } from "@/components/ui/Text/Text";
import type { ProfileLayer } from "@/features/route/RouteProfile/profileLayers";
import { useClientConfig } from "@/hooks/useClientConfig";
import { cn } from "@/lib/cn";
import type { MapTheme } from "@/lib/mapTheme";
import { POPUP_ROWS_MAX } from "@/lib/regulationRows";
import { formatJstHourMinute } from "@/lib/time";
import type { RouteSegmentDetail, SectionFacts } from "@/types/route";
import { BurdenTab } from "./BurdenTab";
import { ElevationTab, SLOPE_STEPS } from "./ElevationTab";
import { RegulationTab } from "./RegulationTab";
import { RoadTab, type RoadFactLine } from "./RoadTab";
import { segmentRoadRows } from "./segmentSummary";

/** 区間へ入る見込みの時刻（日本時間）。無ければ null。 */
function formatSegmentArrivalTime(iso: string | null): string | null {
  return iso === null ? null : formatJstHourMinute(new Date(iso));
}

const TABS = ["elevation", "burden", "road", REGULATION_TAB] as const;
/** ルートで決まるもの（負荷）を持たない道の並びのタブ。 */
const FACT_TABS = ["elevation", "road", REGULATION_TAB] as const;
type SegmentTab = (typeof TABS)[number];
/** 区間の周りの様子を上の帯の語で示すのは、その区分が区間のこの割合以上を占めるときだけ。 */
const SURROUNDINGS_SHARE = 0.3;

/** 選んだ区間の小窓。上の帯に到着予定、その下に「標高・負荷・道路・規制」のタブ。1つのタブは1つのことだけを1つの形で
 * 見せる（標高＝坂を塗った区間の標高の形、負荷＝地図の線と同じ1kmあたりの値と段の色、道路＝区分と占める長さ、規制＝区間にかかる警察の台帳の
 * 写しの規制の種類と効く時）。タブの中身の大きさは中身に合わせ、幅はタブの列が入る幅から小窓の幅の上限まで（超える文は折り返す）。
 * 選んだタブは端末に覚え、次に押した区間でも同じタブで開く。 */
export default function SegmentDetail({
  segment,
  layers,
  mapTheme,
  label,
  facts = [],
  children,
}: {
  /** ルートの区間か、地図で押した道の事実（届く前はnullで、上の帯だけを出す）。押した道はルートで決まるもの（到着予定・負荷・
   * 規制の見込み・走る向き）を持たないので、負荷のタブを出さず、勾配は向きを付けずに言う。 */
  segment: SectionFacts | RouteSegmentDetail | null;
  /** グラフに重ねられる層の全部（「道路」のタブは、グラフで選んでいるかによらず帯の層の全部から組む）。 */
  layers: readonly ProfileLayer[];
  /** 地図の地の色（負荷の段の色を、地図の線と同じにする）。 */
  mapTheme: MapTheme;
  /** 上の帯の名前（読み上げ）。省くと区間の詳細。 */
  label?: string;
  /** 「道路」のタブの区分の下に並べる道の事実（押した道の路面等）。 */
  facts?: readonly RoadFactLine[];
  /** 上の帯の頭に置くもの（押した道の線の見本と名前）。 */
  children?: ReactNode;
}) {
  const t = useTranslations();
  const route = segment !== null && "penalty" in segment ? segment : null;
  const tabs = route === null ? FACT_TABS : TABS;
  const { tab: chosen, onTabChange } = useContext(PopupTab);
  const tab = (tabs as readonly string[]).includes(chosen) ? (chosen as SegmentTab) : "road";
  const arrival = formatSegmentArrivalTime(route?.estimated_arrival_time ?? null);
  const { map_layers: roadLayers, avoidance } = useClientConfig().roadClasses;
  // 「道路」のタブの行と、区間の周りの様子（公園・水辺）の一番多い区分。
  const { roads, surroundings } = useMemo(() => {
    if (segment === null) return { roads: [], surroundings: null };
    const rows = segmentRoadRows(
      segment,
      layers,
      avoidance.rows,
      roadLayers.map((layer) => layer.id),
    );
    return {
      roads: rows.filter((row) => !row.surroundings).slice(0, POPUP_ROWS_MAX),
      surroundings:
        rows.find((row) => row.surroundings && row.share !== null && row.share >= SURROUNDINGS_SHARE) ?? null,
    };
  }, [segment, layers, avoidance.rows, roadLayers]);
  return (
    <div className="flex flex-col gap-1 tabular-nums">
      <PopupHeader label={label ?? t("route.segment.header")}>
        {children}
        {arrival !== null && (
          <span className={cn(textVariants({ variant: "hint" }), "whitespace-nowrap")}>
            <span className="sr-only">{t("route.segment.arrivalPrefix")}</span>
            {t("route.figures.arrival", { time: arrival })}
          </span>
        )}
        {surroundings && (
          <span className={cn(textVariants({ variant: "hint" }), "whitespace-nowrap")}>
            {t("route.segment.along", { label: surroundings.label })}
          </span>
        )}
      </PopupHeader>
      {segment !== null && (
        <Tabs value={tab} onValueChange={onTabChange} className="w-max max-w-68 min-w-48">
          {/* 小窓の外枠（地図のボタンと同じ四角に近い角）に合わせ、帯と札の角も同じ小さな丸みにする。 */}
          <TabsList variant="segmented" aria-label={t("route.segment.tabs")} className="rounded-xs">
            {tabs.map((value) => (
              <TabsTrigger
                key={value}
                value={value}
                usage={
                  value === "elevation"
                    ? t("route.segment.tabUsage.elevation", {
                        slope: String(SLOPE_STEPS[0]),
                        steep: String(SLOPE_STEPS[1]),
                      })
                    : t(`route.segment.tabUsage.${value}`)
                }
                className="rounded-xs"
              >
                {t(`route.segment.tab.${value}`)}
              </TabsTrigger>
            ))}
          </TabsList>
          <div className="mt-1.5">
            <TabsContent value="road">
              <RoadTab rows={roads} facts={facts} />
            </TabsContent>
            <TabsContent value="elevation">
              <ElevationTab segment={segment} signed={route !== null} />
            </TabsContent>
            {route !== null && (
              <TabsContent value="burden">
                <BurdenTab segment={route} mapTheme={mapTheme} />
              </TabsContent>
            )}
            <TabsContent value={REGULATION_TAB}>
              <RegulationTab segment={segment} />
            </TabsContent>
          </div>
        </Tabs>
      )}
      {route?.regulation_margin && (
        // ルートは通る見込みの時間帯を前後に広げて交通規制を見込むので、地図（出発の時刻そのもので塗る）では規制の外に見える道もある。
        <span className={textVariants({ variant: "hint" })}>
          <InfoPopover
            label={t("route.segment.regulationMarginLabel")}
            labelClassName="inline-flex items-center gap-1"
            triggerAriaLabel={t("common.infoOf", { name: t("route.segment.regulationMarginLabel") })}
          >
            {t("route.segment.regulationMargin")}
          </InfoPopover>
        </span>
      )}
    </div>
  );
}
