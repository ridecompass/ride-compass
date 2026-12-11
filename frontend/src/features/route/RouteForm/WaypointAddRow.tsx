"use client";

import { useTranslations } from "next-intl";
import type { ComponentProps } from "react";

import { useSheetLevel } from "@/components/BottomSheet/BottomSheet";
import { Button, EDGE_START } from "@/components/ui/Button/Button";
import { AddMark, RemoveMark } from "@/components/ui/icons/marks";
import { textVariants } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";

import PointRow, { POINT_ROW_FRAME } from "./PointRow";

type PointRowCommon = Pick<
  ComponentProps<typeof PointRow>,
  "target" | "selected" | "mark" | "placing" | "noSaved" | "onOpen" | "onPlaceOnMap"
>;

interface WaypointAddRowProps {
  /** 足そうとしている経由地の行の共通の操作。 */
  row: PointRowCommon;
  /** 経由地の行を足そうとしているか（偽なら「経由地を追加」を出す）。 */
  adding: boolean;
  /** 経由地を上限まで置いたか。 */
  full: boolean;
  /** 置き方の文（行の名前の所に出す短い文と、使い方の文）。 */
  howToPlace: { short: string; sentence: string };
  onAdd: () => void;
  onCancel: () => void;
}

/**
 * 地点の一覧の、足そうとしている経由地の行か「経由地を追加」。上限まで置いたら、その場所で足せないことを言う。
 * スマホの小の段では出さない（足すのは中の段）。
 */
export default function WaypointAddRow({ row, adding, full, howToPlace, onAdd, onCancel }: WaypointAddRowProps) {
  const t = useTranslations();
  const hidden = useSheetLevel() === "small";
  if (adding)
    return (
      <PointRow
        {...row}
        hidden={hidden}
        title={t("route.points.newWaypoint")}
        name={null}
        placeholder={t("route.pointList.newWaypointPlaceholder", { howToPlace: howToPlace.short })}
        usage={t("route.pointList.newWaypointUsage", { howToPlace: howToPlace.sentence })}
      >
        <Button
          variant="ghost"
          size="iconSm"
          className="flex-none"
          aria-label={t("route.pointList.cancelAdding")}
          onClick={onCancel}
          usage={t("route.pointList.cancelAddingUsage")}
        >
          <RemoveMark />
        </Button>
        <span className="size-7 flex-none" />
      </PointRow>
    );
  return (
    // 地点の行と同じ余白と縁の内側で、名前の列から始める。
    <li className={cn("flex min-h-row items-center", POINT_ROW_FRAME)} hidden={hidden}>
      <div className="flex items-center pl-name">
        {full ? (
          <p className={textVariants({ variant: "hint" })}>{t("route.pointList.waypointsFull")}</p>
        ) : (
          <Button
            variant="text"
            size="sm"
            className={EDGE_START}
            onClick={onAdd}
            usage={t("route.pointList.addWaypointUsage", { placing: String(row.placing) })}
          >
            <AddMark />
            {t("route.pointList.addWaypoint")}
          </Button>
        )}
      </div>
    </li>
  );
}
