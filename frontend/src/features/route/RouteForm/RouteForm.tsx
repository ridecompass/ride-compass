"use client";

import { useTranslations } from "next-intl";
import type { ComponentProps, ReactNode } from "react";

import { SHEET_CLOSED_HIDDEN } from "@/components/BottomSheet/BottomSheet";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import { ROUTE_SHAPE_NAMES } from "@/features/route/savedConditions";
import { Button, EDGE_START } from "@/components/ui/Button/Button";
import { SplitRow } from "@/components/ui/SplitRow/SplitRow";
import { textVariants } from "@/components/ui/Text/Text";
import CreateRouteButton from "@/features/route/GenerateRouteActions/CreateRouteButton";
import RouteCountPicker from "@/features/route/GenerateRouteActions/RouteCountPicker";
import { useIsMobile } from "@/hooks/useIsMobile";
import PointList, { usePointNames } from "./PointList";
import { pointTitle } from "@/features/route/pointNames";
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

/**
 * スマホの板の下に貼り付ける「ルート生成」。どの顔・どの段でも見せ、作り方の選択である距離をその右につなぎ、受けた`lead`
 * （どこから何を作るかの1行。ボタンだけでは何ができるのかが読めない）を左に置く。
 */
export function MobileGenerateBar({
  conditions,
  generation,
  lead,
}: {
  conditions: DistanceConditions;
  generation: RouteFormProps["generation"];
  lead: ReactNode;
}) {
  return (
    <div className="sticky bottom-0 z-10 mt-2 flex bg-background">
      <CreateRouteButton
        generation={generation}
        lead={lead}
        option={(variant) => <DistanceChip conditions={conditions} variant={variant} />}
      />
    </div>
  );
}

/**
 * 「ルート生成」の左に置く、どこから何を作るかの1行（周回は出発地と周回、目的地へは出発地 → 目的地）。押すと
 * 地点の行を開く。目的地へ向かうのに目的地が無ければ目的地が未設定であることを出し、押すと目的地を選んで開く（地図をタップすると置ける）。
 */
export function PointsSummary({
  onOpen,
  ...source
}: Pick<PointListProps, "conditions" | "origin" | "originManual" | "originLocated" | "originFound"> & {
  onOpen: () => void;
}) {
  const t = useTranslations();
  const { names } = usePointNames(source);
  const { conditions } = source;
  const { loop, destination } = conditions;
  const destinationNeeded = !loop && destination === null;
  return (
    <Button
      variant="text"
      size="sm"
      className="min-w-0 flex-1 shrink justify-start"
      onClick={() => {
        if (destinationNeeded) conditions.selectPoint({ role: "destination" });
        onOpen();
      }}
      usage={t("route.routeForm.pointsSummaryUsage", { destinationNeeded: String(destinationNeeded) })}
    >
      {destinationNeeded ? (
        <span className="truncate">
          {t("route.pointRow.name", { title: pointTitle({ role: "destination" }), name: t("route.points.unset") })}
        </span>
      ) : (
        <>
          <span className="truncate">{names.origin}</span>
          {loop ? (
            <>
              <LoopRouteIcon />
              {ROUTE_SHAPE_NAMES.loop}
            </>
          ) : (
            <>
              <span aria-hidden="true">→</span>
              <span className="truncate">{names.destination}</span>
            </>
          )}
        </>
      )}
    </Button>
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
