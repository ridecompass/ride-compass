"use client";

import { useTranslations } from "next-intl";
import { useState, type ComponentProps, type ReactNode } from "react";

import { Button } from "@/components/ui/Button/Button";
import { Dot } from "@/components/ui/Dot/Dot";
import { GenerateRoutesIcon } from "@/components/ui/icons/lucideIcons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { Spinner } from "@/components/ui/Spinner/Spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import { CONDITIONS_DIRTY_TEXT, type useRouteGeneration } from "@/features/route/useRouteGeneration";
import { cn } from "@/lib/cn";
import { MAP_OVERLAY_GROUP_LABELS } from "@/lib/mapDisplay/overlayGroups";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import { DisclosureMark } from "@/components/ui/icons/marks";

const ROUTE_COUNTS = Array.from(
  { length: routeGenerateConfig.max_routes - routeGenerateConfig.min_routes + 1 },
  (_, i) => routeGenerateConfig.min_routes + i,
);

interface GenerateRouteActionsProps {
  generation: Pick<
    ReturnType<typeof useRouteGeneration>,
    "conditionsDirty" | "running" | "progressLabel" | "submit" | "cancel"
  >;
  /** 一度に作る候補の数。入力のままの文字列で受け取り、文字列で上げる。 */
  routeCount: Pick<GenerationConditionsState, "maxRoutesInput" | "setMaxRoutesInput">;
}

/** 一度に作る候補の数の選び手（「8件」と開閉の印。押すと件数を並べた小窓を開き、選ぶと閉じる）。 */
export function RouteCountPicker({ routeCount }: Pick<GenerateRouteActionsProps, "routeCount">) {
  const t = useTranslations();
  const [choosingCount, setChoosingCount] = useState(false);
  return (
    <Popover open={choosingCount} onOpenChange={setChoosingCount}>
      <PopoverTrigger asChild>
        {/* 今の数を出す選び手なので、数を文字で出す（5-1 の「画面の値を名前に含む操作」）。 */}
        <Button
          size="sm"
          className="tabular-nums"
          aria-label={t("route.generate.countWithValue", { count: routeCount.maxRoutesInput })}
          usage={t("route.generate.countUsage")}
        >
          {t("route.generate.countValue", { count: routeCount.maxRoutesInput })}
          <DisclosureMark className="text-muted" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="px-1.5 py-1.5" side="bottom" align="end" aria-label={t("route.generate.chooseCount")}>
        <ToggleGroup
          variant="chips"
          className="grid w-max grid-cols-5"
          value={routeCount.maxRoutesInput}
          onValueChange={(count) => {
            routeCount.setMaxRoutesInput(count);
            setChoosingCount(false);
          }}
          aria-label={t("route.generate.count")}
          usage={t("route.generate.chooseCountUsage")}
        >
          {ROUTE_COUNTS.map((count) => (
            <ToggleGroupItem
              key={count}
              value={String(count)}
              className="justify-center tabular-nums"
              aria-label={t("route.generate.countValue", { count: String(count) })}
            >
              {count}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </PopoverContent>
    </Popover>
  );
}

/**
 * 「ルート生成」のボタン（PC の見出し・スマホの板の両方）。条件を変えている本人は設定の側を見ているので、押すべきボタンに印を付けて
 * 知らせる。作っている間は、押した新しい条件で作り直しているので知らせず、押したことが分かるよう形を回る輪に、文字を進み方に替える
 * （結果は別の画面に出るので、押した所で知らせる）。
 */
export function GenerateButton({
  generation,
  icon,
  dirtyLabel,
  usage,
  className,
  ...props
}: Omit<ComponentProps<typeof Button>, "children" | "onClick" | "aria-label" | "usage"> & {
  generation: Pick<ReturnType<typeof useRouteGeneration>, "conditionsDirty" | "running" | "progressLabel" | "submit">;
  /** 作っていない間に文字の前に出す形（無ければ出さない）。 */
  icon?: ReactNode;
  /** 条件を変えたときの読み上げの名前（ボタンに出している文字を受けて組む）。 */
  dirtyLabel: (label: string) => string;
  /** 使い方の文（印を付けているかを受けて組む）。 */
  usage: (dirty: boolean) => string;
}) {
  const t = useTranslations();
  const showDirty = generation.conditionsDirty && !generation.running;
  const label = generation.progressLabel ?? t("route.generate.name");
  return (
    <Button
      {...props}
      className={cn("relative", className)}
      onClick={() => void generation.submit()}
      aria-label={showDirty ? dirtyLabel(label) : undefined}
      usage={usage(showDirty)}
    >
      {showDirty && <Dot tone="warning" placement="corner" aria-hidden="true" />}
      {generation.running ? <Spinner size={18} /> : icon}
      {label}
    </Button>
  );
}

/** 作っている間だけ出す「キャンセル」。押すと作るのをやめ、作る前の画面に戻る。 */
export function CancelGenerationButton({
  generation,
}: {
  generation: Pick<ReturnType<typeof useRouteGeneration>, "running" | "cancel">;
}) {
  const t = useTranslations("route.generation");
  if (!generation.running) return null;
  return (
    <Button className="whitespace-nowrap" onClick={generation.cancel} usage={t("cancelUsage")}>
      {t("cancel")}
    </Button>
  );
}

/** PC の「ルート設定」の見出し行の右端の操作。どのタブを見ていても押せるよう、タブの中身ではなく見出しに置く（スマホの主役は`CreateRouteButton`）。 */
export default function GenerateRouteActions({ generation, routeCount }: GenerateRouteActionsProps) {
  const t = useTranslations();
  return (
    <div className="flex items-center gap-1">
      <RouteCountPicker routeCount={routeCount} />
      <GenerateButton
        generation={generation}
        variant="primary"
        size="lg"
        icon={<GenerateRoutesIcon />}
        dirtyLabel={() => t("route.generate.nameDirty", { dirty: CONDITIONS_DIRTY_TEXT })}
        usage={(dirty) =>
          t("route.generate.usage", {
            dirty: String(dirty),
            dirtyText: CONDITIONS_DIRTY_TEXT,
            road: MAP_OVERLAY_GROUP_LABELS.road,
          })
        }
      />
      <CancelGenerationButton generation={generation} />
    </div>
  );
}
