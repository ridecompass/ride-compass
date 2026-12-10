"use client";

import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { translate } from "@/i18n/config";

import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import { DISTANCE_STEP_KM } from "@/features/route/savedConditions";
import { Button } from "@/components/ui/Button/Button";
import { Toggle } from "@/components/ui/Toggle/Toggle";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import Ruler, { type RulerFrame } from "@/components/ui/Ruler/Ruler";
import { useClientConfig } from "@/hooks/useClientConfig";
import { CLIENT_TUNING_IDS, clientTuningValue } from "@/lib/clientConfig";
import { cn } from "@/lib/cn";
import { DisclosureMark } from "@/components/ui/icons/marks";

export type DistanceConditions = Pick<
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
export function distanceText(distanceTargeted: boolean, distanceInput: string): string {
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
 * 距離の目盛り。目的地へ向かうときは、目盛りの左に「指定なし」を置き、選ぶと目盛りを薄くする。目盛りに触れると距離を決め直す
 * （周回はいつも長さを決めるので「指定なし」を持たない）。右の(i)の奥に、目標の意味と許容差を書く。
 */
export function DistanceSetting({ conditions }: { conditions: DistanceConditions }) {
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
export function DistanceChip({
  conditions,
  variant,
}: {
  conditions: DistanceConditions;
  variant: "primary" | "secondary";
}) {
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
