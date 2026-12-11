"use client";

import { useTranslations } from "next-intl";
import { type ComponentProps, useState } from "react";

import { SHEET_CLOSED_HIDDEN, type SheetLevel } from "@/components/BottomSheet/BottomSheet";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import { ROUTE_SHAPE_NAMES } from "@/features/route/savedConditions";
import { Button, EDGE_START } from "@/components/ui/Button/Button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { SplitRow } from "@/components/ui/SplitRow/SplitRow";
import { textVariants } from "@/components/ui/Text/Text";
import CreateRouteButton from "@/features/route/GenerateRouteActions/CreateRouteButton";
import RouteCountPicker from "@/features/route/GenerateRouteActions/RouteCountPicker";
import { useIsMobile } from "@/hooks/useIsMobile";
import PointList from "./PointList";
import { GoalFlagIcon, LoopRouteIcon } from "@/components/ui/icons/icons";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { cn } from "@/lib/cn";
import { DisclosureMark, ForwardMark } from "@/components/ui/icons/marks";
import { type DistanceConditions, DistanceSetting, distanceText } from "./DistanceSetting";
import { ClosedItinerary, DistanceChip, type ItineraryRide } from "./Itinerary";

/** 「ルート設定」の顔。`generate` は条件の顔で、ほかは「詳しい条件」のタブ（タブ列は `SettingsTabsList.tsx`、中身は `RouteDetailsForm.tsx`）。 */
export type SettingsTab = "generate" | "weights" | "exclusions" | "saved";

type PointListProps = ComponentProps<typeof PointList>;

interface RouteFormProps extends Omit<PointListProps, "conditions" | "footer" | "itinerary" | "waypointsFolded"> {
  /** 生成の条件と、それを変える操作。距離・候補数は入力のままの文字列で受け取り、文字列で上げる。 */
  conditions: PointListProps["conditions"] &
    DistanceConditions &
    Pick<GenerationConditionsState, "switchShape" | "maxRoutesInput" | "setMaxRoutesInput">;
  /** 「ルート生成」が作る生成（PC は条件の下に置く。スマホの板は見出しに置くので `GenerateSplitButton` が持つ）。 */
  generation: ComponentProps<typeof CreateRouteButton>["generation"];
  /** 「詳しい条件 ›」を押した。 */
  onOpenDetails: () => void;
  /** スマホの旅程の札が変える走行条件（PC は地図の右の列が持つ）。 */
  ride: ItineraryRide;
  /** スマホの板の段。 */
  sheetLevel: SheetLevel;
  /** スマホの閉じた段の経由地の丸を押した。 */
  onOpenWaypoints: () => void;
}

/**
 * 「ルート設定」の条件の顔。PC は形の切り替え・地点の行・距離の目盛り・「ルート生成」を上から流れの順に並べる。スマホは旅程の形に
 * する: 閉じた段は横の1本の帯（`ClosedItinerary`）、小・中の段は地点の行を縦の線でつなぎ、出発地の行に出発時刻・巡航速度・距離の札を
 * 置く。小の段は経由地を件数の1行に畳む。形の切り替えと「ルート生成」は板の見出し（`GenerateSplitButton`）が持つ。
 */
export default function RouteForm({
  conditions,
  generation,
  onOpenDetails,
  ride,
  sheetLevel,
  onOpenWaypoints,
  ...points
}: RouteFormProps) {
  const t = useTranslations();
  const isMobile = useIsMobile();
  const details = (
    <Button variant="text" size="sm" onClick={onOpenDetails} usage={t("route.routeForm.detailsUsage")}>
      {t("route.routeForm.details")}
      <ForwardMark />
    </Button>
  );
  if (isMobile) {
    const closed = sheetLevel === "closed";
    return (
      <>
        {closed && (
          <ClosedItinerary
            ride={ride}
            conditions={conditions}
            originLocated={points.originLocated}
            onOpenWaypoints={onOpenWaypoints}
          />
        )}
        {/* 閉じた段でも隠すだけで残す（探しかけの地点の下書きを失わない）。札は帯と二重に描かないよう、閉じた段では描かない。 */}
        <div className={SHEET_CLOSED_HIDDEN}>
          <PointList
            conditions={conditions}
            {...points}
            footer={details}
            itinerary={
              closed
                ? undefined
                : {
                    departure: ride.departure(true),
                    pace: (
                      <>
                        {ride.speed(true)}
                        <DistanceChip conditions={conditions} disclosure />
                      </>
                    ),
                  }
            }
            waypointsFolded={sheetLevel === "small"}
          />
        </div>
      </>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <ShapeToggle conditions={conditions} className="self-start" />
      <div>
        <PointList conditions={conditions} {...points} />
      </div>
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
    </div>
  );
}

type ShapeConditions = Pick<GenerationConditionsState, "loop" | "switchShape">;

/**
 * スマホの板の見出しの右に置く「▼周回｜ルート生成」。左の ▼ で周回と目的地を選び、右で作る。どの顔・どの段でも同じ所に置く。
 */
export function GenerateSplitButton({
  conditions,
  generation,
}: {
  conditions: ShapeConditions;
  generation: RouteFormProps["generation"];
}) {
  return (
    <CreateRouteButton
      generation={generation}
      shape={(variant) => <ShapeMenu conditions={conditions} variant={variant} />}
    />
  );
}

/** 「ルート生成」の左につなぐ形の選び手。押すと、周回と目的地の切り替えを吹き出しで開き、選ぶと閉じる。 */
function ShapeMenu({ conditions, variant }: { conditions: ShapeConditions; variant: "primary" | "secondary" }) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const name = ROUTE_SHAPE_NAMES[conditions.loop ? "loop" : "destination"];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant={variant}
          size="lg"
          className={cn(
            "flex-none gap-1 rounded-r-none px-3",
            variant === "primary" ? "border-r-white/40" : "border-r-0",
          )}
          aria-label={t("conditions.bar.withValue", { name: t("route.routeForm.shape"), value: name })}
          usage={t("route.routeForm.shapeUsage")}
        >
          <DisclosureMark />
          {name}
        </Button>
      </PopoverTrigger>
      <PopoverContent side="bottom" align="end" className="p-2">
        <ShapeToggle
          conditions={{
            loop: conditions.loop,
            switchShape: (loop) => {
              conditions.switchShape(loop);
              setOpen(false);
            },
          }}
          className="flex-col items-stretch"
        />
      </PopoverContent>
    </Popover>
  );
}

/** 周回と目的地の切り替え。 */
function ShapeToggle({ conditions, className }: { conditions: ShapeConditions; className: string }) {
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
