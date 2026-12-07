"use client";

import { useTranslations } from "next-intl";
import { useMemo } from "react";

import ProfileChart from "@/features/route/ProfileChart/ProfileChart";
import type { ProfileWaypoint } from "@/features/route/ProfileChart/ProfileMarks";
import { PROFILE_VIEW_HEIGHT, type ProfileScale } from "@/features/route/ProfileChart/profileScale";
import { LENS_QUANTITY_LABEL } from "@/lib/mapDisplay/costLensPaint";
import { costAxisColor, type PenaltyCatalog } from "@/lib/routePenalty";
import type { SelectedRouteSegment } from "@/types/route";

import { columnAtKm, profileBoxes, type ProfileBox } from "./profileGeometry";

interface DifficultyProfileProps {
  scale: ProfileScale;
  /** 下から積む軸の並び。 */
  axisOrder: readonly string[];
  /** 軸の色を引く、費用の軸の一覧。 */
  catalog: Pick<PenaltyCatalog, "axisColors" | "loaded">;
  selected: SelectedRouteSegment | null;
  onSelect?: (selection: SelectedRouteSegment) => void;
  progressKm: number | null;
  waypoints: readonly ProfileWaypoint[];
  riding: boolean;
}

function boxesPath(boxes: readonly ProfileBox[], xOf: (km: number) => number): string {
  return boxes
    .map(
      (box) =>
        `M${xOf(box.startKm)} ${PROFILE_VIEW_HEIGHT - box.top}H${xOf(box.endKm)}V${PROFILE_VIEW_HEIGHT - box.bottom}H${xOf(box.startKm)}Z`,
    )
    .join("");
}

/** 区間ごとの難所。横が距離、縦が区間ごとの1kmあたりの道の難所で、塗った面積が難所の要因ごとの和になる。 */
export default function DifficultyProfile({
  scale,
  axisOrder,
  catalog,
  selected,
  onSelect,
  progressKm,
  waypoints,
  riding,
}: DifficultyProfileProps) {
  // 塗る形はルートと横軸が変わったときだけ組む（なぞる間に動くのは、カーソルの線と選んだ区間の帯だけ）。
  const t = useTranslations("route.difficulty");
  const paths = useMemo(() => {
    const byAxis = profileBoxes(scale.columns, axisOrder);
    return {
      byAxis: axisOrder.flatMap((axisId) => {
        const boxes = byAxis.get(axisId) ?? [];
        return boxes.length === 0 ? [] : [{ axisId, d: boxesPath(boxes, scale.xOf) }];
      }),
      boxes: [...byAxis.values()].flat(),
    };
  }, [scale, axisOrder]);
  // 現在地の印は、その距離の柱の上端に置く。
  const progressColumn = progressKm === null ? null : columnAtKm(scale.columns, progressKm);
  const progressTops = paths.boxes
    .filter((box) => box.startKm === progressColumn?.column.startKm)
    .map((box) => box.top);
  const progressMarkY = progressTops.length === 0 ? null : PROFILE_VIEW_HEIGHT - Math.max(...progressTops);

  return (
    <ProfileChart
      scale={scale}
      label={t("chart")}
      usage={t("usage", { quantity: LENS_QUANTITY_LABEL })}
      selected={selected}
      onSelect={onSelect}
      progressKm={progressKm}
      progressMarkY={progressMarkY}
      waypoints={waypoints}
      riding={riding}
    >
      {paths.byAxis.map(({ axisId, d }) => (
        <path key={axisId} d={d} fill={costAxisColor(catalog, axisId)} />
      ))}
    </ProfileChart>
  );
}
