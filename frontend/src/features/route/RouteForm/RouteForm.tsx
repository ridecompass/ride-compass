"use client";

import { useTranslations } from "next-intl";
import { type ComponentProps, useId, useState } from "react";

import { translate } from "@/i18n/config";

import { SHEET_CLOSED_HIDDEN } from "@/components/BottomSheet/BottomSheet";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import { DISTANCE_STEP_KM, ROUTE_SHAPE_NAMES } from "@/features/route/savedConditions";
import { Button, EDGE_START } from "@/components/ui/Button/Button";
import { SplitRow } from "@/components/ui/SplitRow/SplitRow";
import { textVariants } from "@/components/ui/Text/Text";
import CreateRouteButton from "@/features/route/GenerateRouteActions/CreateRouteButton";
import RouteCountPicker from "@/features/route/GenerateRouteActions/RouteCountPicker";
import { useIsMobile } from "@/hooks/useIsMobile";
import PointList from "./PointList";
import { GoalFlagIcon, LoopRouteIcon } from "@/components/ui/icons/icons";
import { Toggle } from "@/components/ui/Toggle/Toggle";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import Ruler, { type RulerFrame } from "@/components/ui/Ruler/Ruler";
import { useClientConfig } from "@/hooks/useClientConfig";
import { CLIENT_TUNING_IDS, clientTuningValue } from "@/lib/clientConfig";
import { cn } from "@/lib/cn";
import { DisclosureMark, ForwardMark } from "@/components/ui/icons/marks";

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

type DistanceConditions = Pick<
  GenerationConditionsState,
  "loop" | "distanceInput" | "setDistanceInput" | "distanceTargeted" | "setDistanceTargeted"
>;

const MAX_DISTANCE_KM = routeGenerateConfig.max_distance_km;
/** 距離の目標のルーラーのコマ。止まる刻みごとに1コマで（下限は1刻み分）、20kmごとに長い線と数字を、その間の10kmに中の線を置く。 */
const DISTANCE_FRAMES: RulerFrame[] = Array.from({ length: Math.floor(MAX_DISTANCE_KM / DISTANCE_STEP_KM) }, (_, i) => {
  const km = rulerKm(i);
  const tick = km % 20 === 0 ? "major" : km % 10 === 0 ? "mid" : undefined;
  return { label: `${km}km`, tick, tickLabel: tick === "major" ? String(km) : undefined };
});

/** 目盛りの`index`番目のコマの距離（km）。 */
function rulerKm(index: number): number {
  return (index + 1) * DISTANCE_STEP_KM;
}

/** 距離`distanceInput`（km）のコマの番号。 */
function rulerIndex(distanceInput: string): number {
  return Number(distanceInput) / DISTANCE_STEP_KM - 1;
}

/** 距離の値の文。距離を指定していなければ「指定なし」。 */
function distanceText(distanceTargeted: boolean, distanceInput: string): string {
  return distanceTargeted
    ? translate("route.routeForm.distanceValue", { distance: distanceInput })
    : translate("route.routeForm.noDistance");
}

// 割合も長さも小数1桁へ丸める（0.15×100は15.000000000000002になる）。
function toleranceSentence(ratio: number, distanceInput: string): string {
  const percent = Math.round(ratio * 1000) / 10;
  const km = Math.round(Number(distanceInput) * ratio * 10) / 10;
  return translate("route.routeForm.tolerance", { percent: String(percent), distance: distanceInput, km: String(km) });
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

/**
 * 距離の目盛り。目的地へ向かうときは、目盛りの左に「指定なし」を置き、選ぶと目盛りを薄くする。目盛りに触れると距離を決め直す
 * （周回はいつも長さを決めるので「指定なし」を持たない）。右の(i)の奥に、目標の意味と許容差を書く。
 */
function DistanceSetting({ conditions }: { conditions: DistanceConditions }) {
  const t = useTranslations();
  const { loop, distanceTargeted, setDistanceTargeted, distanceInput, setDistanceInput } = conditions;
  // 許容差は管理画面の較正値（目標の距離に対する割合）。引けない間は幅の文を出さない（較正したのとは別の数を出さない）。
  const distanceToleranceRatio = clientTuningValue(useClientConfig(), CLIENT_TUNING_IDS.distanceToleranceRatio);
  const lengthName = t(loop ? "route.routeForm.loopLength" : "route.routeForm.routeLength");
  // 周回は「指定なし」を持たないので、決めた側の選択（目的地へ戻ったときに使う）を書き換えない。
  const target = () => !loop && setDistanceTargeted(true);
  return (
    <div className="flex min-w-0 items-end gap-2">
      {!loop && (
        <Toggle
          variant="outline"
          className="mb-1 flex-none"
          pressed={!distanceTargeted}
          onClick={() => setDistanceTargeted(!distanceTargeted)}
          usage={t("route.routeForm.noDistanceUsage")}
        >
          {t("route.routeForm.noDistance")}
        </Toggle>
      )}
      <div className={cn("min-w-0 flex-1", !distanceTargeted && "opacity-40")} onPointerDown={target}>
        <Ruler
          frames={DISTANCE_FRAMES}
          index={rulerIndex(distanceInput)}
          onIndexChange={(i) => {
            setDistanceInput(String(rulerKm(i)));
            target();
          }}
          ariaLabel={lengthName}
          className="touch-pan-y"
          usage={t("route.routeForm.distanceUsage")}
        />
      </div>
      <InfoPopover triggerAriaLabel={t("common.infoOf", { name: lengthName })} triggerClassName="flex-none mb-1">
        <GuideText
          text={[
            t("route.routeForm.distanceGuide"),
            ...(distanceToleranceRatio === undefined ? [] : [toleranceSentence(distanceToleranceRatio, distanceInput)]),
            t("route.routeForm.distanceGuideOff", { costWording: routeGenerateConfig.cost_wording }),
            t("route.routeForm.distanceGuideBusy", { km: String(routeGenerateConfig.busy_safe_distance_km) }),
          ].join("\n")}
        />
      </InfoPopover>
    </div>
  );
}

/** 「ルート生成」の右につなぐ距離の操作。押すと、ボタンの上に距離の目盛りを開く。 */
function DistanceChip({ conditions, variant }: { conditions: DistanceConditions; variant: "primary" | "secondary" }) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const value = distanceText(conditions.distanceTargeted, conditions.distanceInput);
  return (
    <>
      <Button
        variant={variant}
        size="lg"
        className={cn(
          "flex-none gap-1 rounded-l-none px-3 tabular-nums",
          variant === "primary" ? "border-l-white/40" : "border-l-0",
        )}
        aria-expanded={open}
        aria-controls={panelId}
        data-state={open ? "open" : "closed"}
        onClick={() => setOpen(!open)}
        usage={t("route.routeForm.distanceUsage")}
      >
        {t("route.routeForm.distanceChip", { loop: String(conditions.loop), value })}
        <DisclosureMark className={cn(open && "rotate-180")} />
      </Button>
      {open && (
        <div id={panelId} className="order-first min-w-0 basis-full pb-2">
          <DistanceSetting conditions={conditions} />
        </div>
      )}
    </>
  );
}
