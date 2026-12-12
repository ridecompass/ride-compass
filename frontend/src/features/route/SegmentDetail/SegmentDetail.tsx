"use client";

import { useTranslations } from "next-intl";
import { useMemo } from "react";
import { PopupHeader } from "@/components/MapPopup/MapPopupParts";
import { List } from "@/components/ui/List/List";
import { Button } from "@/components/ui/Button/Button";
import { Dot } from "@/components/ui/Dot/Dot";
import { GradientAxisIcon } from "@/components/ui/icons/layerIcons";
import { ShowSectionOnMapIcon } from "@/components/ui/icons/lucideIcons";
import { textVariants } from "@/components/ui/Text/Text";
import {
  segmentBandShares,
  segmentGrades,
  type BandLayer,
  type LineLayer,
  type ProfileLayer,
} from "@/features/route/RouteProfile/profileLayers";
import PenaltyBreakdown from "@/components/MapPopup/PenaltyBreakdown";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { cn } from "@/lib/cn";
import { reachesMinute } from "@/lib/duration";
import { formatPenalty, penaltyRows } from "@/lib/routePenalty";
import type { RoadTrackRow } from "@/lib/mapDisplay/roadTracks";
import { formatJstHourMinute } from "@/lib/time";
import type { SelectedRouteSegment } from "@/types/route";
import RailReason from "./RailReason";

const isLineLayer = (layer: ProfileLayer): layer is LineLayer => layer.draw.kind === "line";

/** 勾配（%）を符号つきで。 */
const formatGrade = (grade: number) => `${grade >= 0 ? "+" : ""}${grade.toFixed(1)}%`;

/** 区間へ入る見込みの時刻（日本時間）。無ければ null。 */
function formatSegmentArrivalTime(iso: string | null): string | null {
  return iso === null ? null : formatJstHourMinute(new Date(iso));
}

/** 「区間を地図に表示」。区間を選んでも地図は動かないので、地図を区間へ寄せるのは押したときだけ（道のりのグラフの右上）。 */
export interface SectionOnMap {
  /** 選んだ区間が地図の見えている所の外にあるか。外ならボタンを色で目立たせる（地図に線と印が見えない理由の代わりに、次に押すものを見せる）。 */
  readonly outside: boolean;
  readonly onShow: () => void;
}

export function SectionOnMapButton({ onMap }: { onMap: SectionOnMap }) {
  const t = useTranslations("route.segment");
  return (
    // 隣の「情報」（`features/route/RouteProfile/ProfileLayerPicker.tsx: ProfilePickerButton`）と同じ高さと段にそろえ、区間が地図の外に
    // あるときだけ塗って目立たせる。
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

/** 選んだ区間の小窓（道のりのグラフの表示の断面）。上の帯に到達予想、その下にグラフで選んでいる層の区間の値（線の層は平均と最大の
 * 勾配、帯の層は区間に占める区分の割合の多い順）と、分に丸めて1分以上になる軸の負荷を出す。1分に満たない負荷は、どの軸でも
 * 区間を避けるかの判断を変えないので出さない。 */
export default function SegmentDetail({
  selection,
  layers,
}: {
  selection: SelectedRouteSegment;
  /** グラフで選んでいる層。 */
  layers: readonly ProfileLayer[];
}) {
  const t = useTranslations("route.segment");
  const tFigures = useTranslations("route.figures");
  const costCatalog = useCostAxisCatalog();
  const { segment } = selection;
  // 区間の層の値。値の無い線の層は出さない。
  const { lines, bands } = useMemo(() => {
    const found = {
      lines: [] as { layer: LineLayer; mean: number; sustained: number | null }[],
      bands: [] as { layer: BandLayer; row: RoadTrackRow; share: number }[],
    };
    for (const layer of layers) {
      if (isLineLayer(layer)) {
        const grades = segmentGrades(segment, layer);
        if (grades !== null) found.lines.push({ layer, ...grades });
      } else {
        for (const { row, share } of segmentBandShares(segment, layer)) found.bands.push({ layer, row, share });
      }
    }
    return found;
  }, [segment, layers]);
  const arrival = formatSegmentArrivalTime(segment.estimated_arrival_time);
  return (
    <div className="flex flex-col gap-1 tabular-nums">
      <PopupHeader label={t("header")}>
        {arrival !== null && (
          <span className={cn(textVariants({ variant: "hint" }), "whitespace-nowrap")}>
            <span className="sr-only">{t("arrivalPrefix")}</span>
            {tFigures("arrival", { time: arrival })}
          </span>
        )}
      </PopupHeader>
      <RailReason segment={segment} />
      {(lines.length > 0 || bands.length > 0) && (
        <div role="group" aria-label={t("layerValues")} className="flex flex-col gap-1">
          {lines.map(({ layer, mean, sustained }) => (
            <span key={layer.id} className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className="inline-flex text-muted">
                <GradientAxisIcon size={14} />
              </span>
              <span className="sr-only">{t("layerGrade", { layer: layer.label })}</span>
              <span className="font-bold">{t("mean", { grade: formatGrade(mean) })}</span>
              {sustained !== null && (
                <span className={textVariants({ variant: "hint" })}>{t("max", { grade: formatGrade(sustained) })}</span>
              )}
            </span>
          ))}
          {bands.length > 0 && (
            // 負荷の内訳の行と同じ形の行で並べる。札にして横へ並べると、小窓の幅が札の行で決まって広がる。
            <List textRows className="text-body">
              {bands.map(({ layer, row, share }) => (
                <li key={`${layer.id}-${row.key}`} className="flex items-baseline gap-1.5">
                  <Dot tone="none" style={{ backgroundColor: row.color }} />
                  <span>
                    <span className="sr-only">{layer.label} </span>
                    {row.label}
                  </span>
                  <span className="ml-auto pl-2">{Math.round(share * 100)}%</span>
                </li>
              ))}
            </List>
          )}
        </div>
      )}
      <PenaltyBreakdown
        total={null}
        items={penaltyRows(segment.penalty.axis_seconds, costCatalog).flatMap((row) =>
          reachesMinute(row.seconds) ? [{ row, text: formatPenalty(row.seconds) }] : [],
        )}
      />
    </div>
  );
}
