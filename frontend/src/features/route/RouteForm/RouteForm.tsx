"use client";

import { useTranslations } from "next-intl";
import { type ComponentProps, type ReactNode, useState } from "react";

import { useSheetLevel } from "@/components/BottomSheet/BottomSheet";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import { ROUTE_SHAPE_NAMES } from "@/features/route/generationConditions";
import { Button } from "@/components/ui/Button/Button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { SplitRow } from "@/components/ui/SplitRow/SplitRow";
import CreateRouteButton from "@/features/route/GenerateRouteActions/CreateRouteButton";
import RouteCountPicker from "@/features/route/GenerateRouteActions/RouteCountPicker";
import RouteProfilePicker, { type ProfileConditions } from "@/features/route/RouteProfilePicker/RouteProfilePicker";
import { useIsMobile } from "@/hooks/useIsMobile";
import PointList from "./PointList";
import BandSection from "./BandSection";
import { GoalFlagIcon, LoopRouteIcon } from "@/components/ui/icons/icons";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { cn } from "@/lib/cn";
import { textVariants } from "@/components/ui/Text/Text";
import { DisclosureMark, ForwardMark } from "@/components/ui/icons/marks";
import type { DistanceConditions } from "./DistanceSetting";
import { DistanceChip, ItineraryLine, type ItineraryRide } from "./Itinerary";

/** 「ルート設定」の顔。`generate` は条件の顔で、ほかは「詳細設定」のタブ（タブ列は `SettingsTabsList.tsx`、中身は `RouteDetailsForm.tsx`）。 */
export type SettingsTab = "generate" | "weights" | "exclusions";

type PointListProps = ComponentProps<typeof PointList>;

interface RouteFormProps extends Omit<
  PointListProps,
  "conditions" | "footer" | "underlay" | "originEnd" | "originBelow"
> {
  /** 生成の条件と、それを変える操作。距離・候補数は入力のままの文字列で受け取り、文字列で上げる。 */
  conditions: PointListProps["conditions"] &
    DistanceConditions &
    ProfileConditions &
    Pick<GenerationConditionsState, "switchShape" | "maxRoutesInput" | "setMaxRoutesInput" | "bands" | "setDrawing">;
  /** 「ルート生成」が作る生成（PC は条件の下の「▼周回｜ルート生成」に渡す）。 */
  generation: ComponentProps<typeof CreateRouteButton>["generation"];
  /** 「詳細設定 ›」を押した。 */
  onOpenDetails: () => void;
  /** 旅程の札が変える走行条件。 */
  ride: ItineraryRide;
  /** スマホの板の閉じた段に出す横の旅程の帯（`features/route/RouteForm/Itinerary.tsx: ClosedItinerary`）。 */
  closedItinerary: ReactNode;
}

/**
 * 「ルート設定」の条件の顔。旅程の形にする: 地点の行を縦の線でつなぎ、出発地の行に出発時刻・巡航速度・距離の札と候補数を置き、その下の行の
 * 左に負荷と道路のプリセット、右に「詳細設定 ›」を置く。スマホの閉じた段は横の1本の帯にする。形の切り替えと「ルート生成」
 * （`GenerateSplitButton`）は、スマホは板の見出しが持ち、PC は条件の下に置く（条件を決めてから押す流れの順）。
 */
export default function RouteForm({
  conditions,
  generation,
  onOpenDetails,
  ride,
  closedItinerary,
  ...points
}: RouteFormProps) {
  const t = useTranslations();
  const isMobile = useIsMobile();
  const footer = (
    <SplitRow
      start={<RouteProfilePicker conditions={conditions} />}
      end={
        <Button variant="text" size="sm" onClick={onOpenDetails} usage={t("route.routeForm.detailsUsage")}>
          {t("route.routeForm.details")}
          <ForwardMark />
        </Button>
      }
    />
  );
  const closed = useSheetLevel() === "closed";
  return (
    <>
      {closed && closedItinerary}
      {/* 閉じた段でも隠すだけで残す（探しかけの地点の下書きを失わない）。札は帯と二重に描かないよう、閉じた段では描かない。 */}
      <div hidden={closed}>
        {/* モック A: 見出しで「どこを走る」と「どう走る」に分ける。 */}
        <h3 className={cn(textVariants({ variant: "label" }), "mb-1")}>どこを走る</h3>
        <PointList
          conditions={conditions}
          {...points}
          footer={<BandSection conditions={conditions} />}
          underlay={!closed && <ItineraryLine />}
        />
        <h3 className={cn(textVariants({ variant: "label" }), "mt-3 mb-1.5 border-t border-border pt-3")}>どう走る</h3>
        <div className="flex flex-wrap gap-1.5">
          {ride.departure(true)}
          {ride.speed(true)}
          <DistanceChip conditions={conditions} disclosure />
        </div>
        <SplitRow
          start={
            <span className="flex gap-1.5">
              <RouteCountPicker routeCount={conditions} />
              <RouteProfilePicker conditions={conditions} />
            </span>
          }
          end={footer.props.end}
        />
      </div>
      {!isMobile && (
        <SplitRow start={null} end={<GenerateSplitButton conditions={conditions} generation={generation} />} />
      )}
    </>
  );
}

type ShapeConditions = Pick<GenerationConditionsState, "loop" | "switchShape">;

/**
 * 「▼周回｜ルート生成」。左の ▼ で周回と目的地を選び、右で作る。スマホは板の見出しの右に、どの顔・どの段でも同じ所に置く。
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
