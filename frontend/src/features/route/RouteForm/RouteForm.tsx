"use client";

import { useTranslations } from "next-intl";
import type { ComponentProps } from "react";

import { SHEET_CLOSED_HIDDEN } from "@/components/BottomSheet/BottomSheet";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import { ROUTE_SHAPE_NAMES } from "@/features/route/savedConditions";
import { Button, EDGE_START } from "@/components/ui/Button/Button";
import { SplitRow } from "@/components/ui/SplitRow/SplitRow";
import { textVariants } from "@/components/ui/Text/Text";
import CreateRouteButton from "@/features/route/GenerateRouteActions/CreateRouteButton";
import RouteCountPicker from "@/features/route/GenerateRouteActions/RouteCountPicker";
import { useIsMobile } from "@/hooks/useIsMobile";
import PointList from "./PointList";
import { GoalFlagIcon, LoopRouteIcon } from "@/components/ui/icons/icons";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { cn } from "@/lib/cn";
import { ForwardMark } from "@/components/ui/icons/marks";
import { DistanceChip, type DistanceConditions, DistanceSetting, distanceText } from "./DistanceSetting";

/** 「ルート設定」の顔。`generate` は条件の顔で、ほかは「詳しい条件」のタブ（タブ列は `SettingsTabsList.tsx`、中身は `RouteDetailsForm.tsx`）。 */
export type SettingsTab = "generate" | "weights" | "exclusions" | "saved";

type PointListProps = ComponentProps<typeof PointList>;

interface RouteFormProps extends Omit<PointListProps, "conditions" | "footer"> {
  /** 生成の条件と、それを変える操作。距離・候補数は入力のままの文字列で受け取り、文字列で上げる。 */
  conditions: PointListProps["conditions"] &
    DistanceConditions &
    Pick<GenerationConditionsState, "switchShape" | "maxRoutesInput" | "setMaxRoutesInput">;
  /** 「ルート生成」が作る生成（PC は条件の下に置く。スマホの板は下に貼り付けるので `MobileGenerateBar` が持つ）。 */
  generation: ComponentProps<typeof CreateRouteButton>["generation"];
  /** 「詳しい条件 ›」を押した。 */
  onOpenDetails: () => void;
}

/**
 * 「ルート設定」の条件の顔: 形の切り替え、出発地から終点までの地点の行、「詳しい条件 ›」。PC は条件を上から流れの順に並べ、距離の目盛りと
 * 「ルート生成」を条件の下に置く。スマホの板は小の段で出発地と終点の行だけを見せ、距離と「ルート生成」は板の下に貼り付ける
 * （`MobileGenerateBar`）。
 */
export default function RouteForm({ conditions, generation, onOpenDetails, ...points }: RouteFormProps) {
  const t = useTranslations();
  const isMobile = useIsMobile();
  const details = (
    <Button variant="text" size="sm" onClick={onOpenDetails} usage={t("route.routeForm.detailsUsage")}>
      {t("route.routeForm.details")}
      <ForwardMark />
    </Button>
  );
  return (
    <div className={cn("flex flex-col gap-2", SHEET_CLOSED_HIDDEN)}>
      <ShapeToggle conditions={conditions} className="self-start" />
      <div>
        <PointList conditions={conditions} {...points} footer={isMobile ? details : undefined} />
      </div>
      {!isMobile && (
        <>
          <div>
            <p className={textVariants({ variant: "note" })}>
              {t("route.routeForm.distanceChip", {
                loop: String(conditions.loop),
                value: distanceText(conditions.distanceTargeted, conditions.distanceInput),
              })}
            </p>
            <DistanceSetting conditions={conditions} />
          </div>
          <SplitRow
            start={<span className={EDGE_START}>{details}</span>}
            end={
              <span className="flex items-center gap-1">
                <RouteCountPicker routeCount={conditions} />
                <CreateRouteButton generation={generation} />
              </span>
            }
          />
        </>
      )}
    </div>
  );
}

/** スマホの板の下に貼り付ける「ルート生成」。どの顔・どの段でも見せ、作り方の選択である距離をその右につなぐ。 */
export function MobileGenerateBar({
  conditions,
  generation,
}: {
  conditions: DistanceConditions;
  generation: RouteFormProps["generation"];
}) {
  return (
    <div className="sticky bottom-0 z-10 mt-2 flex bg-background">
      <CreateRouteButton
        generation={generation}
        option={(variant) => <DistanceChip conditions={conditions} variant={variant} />}
      />
    </div>
  );
}

/** 周回と目的地の切り替え。 */
function ShapeToggle({ conditions, className }: Pick<RouteFormProps, "conditions"> & { className: string }) {
  const t = useTranslations();
  return (
    <ToggleGroup
      variant="compact"
      className={className}
      value={conditions.loop ? "loop" : "destination"}
      onValueChange={(value) => value !== "" && conditions.switchShape(value === "loop")}
      aria-label={t("route.routeForm.shape")}
      usage={t("route.routeForm.shapeUsage")}
    >
      <ToggleGroupItem value="loop">
        <LoopRouteIcon />
        {ROUTE_SHAPE_NAMES.loop}
      </ToggleGroupItem>
      <ToggleGroupItem value="destination">
        <GoalFlagIcon />
        {ROUTE_SHAPE_NAMES.destination}
      </ToggleGroupItem>
    </ToggleGroup>
  );
}
