"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import PointMark from "@/components/PinMark/PointMark";
import { Button } from "@/components/ui/Button/Button";
import { LoopRouteIcon } from "@/components/ui/icons/icons";
import { ValueChip } from "@/components/ValueChip/ValueChip";
import type { ComparedField } from "@/features/route/generationRequest";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import { CONDITIONS_DIRTY_TEXT } from "@/features/route/useRouteGeneration";
import { textVariants } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";
import { type DistanceConditions, DistanceSetting, distanceText } from "./DistanceSetting";
import { POINT_ROW_FRAME } from "./PointRow";

/** 旅程に置く走行条件の札（出発時刻・巡航速度）。走行条件は別の機能が持つので、ページが札を組んで渡す。`disclosure` は ▽ を付けるか、
 * `changed` は候補を作ったときから変えたことの読み上げの文（あれば札を注意の色にする）。 */
export interface ItineraryRide {
  departure: (disclosure: boolean, changed?: string) => ReactNode;
  speed: (disclosure: boolean, changed?: string) => ReactNode;
}

export function DistanceChip({
  conditions,
  disclosure,
  changed,
}: {
  conditions: DistanceConditions;
  disclosure: boolean;
  changed?: string;
}) {
  const t = useTranslations("route.routeForm");
  const label = t("distanceChip", {
    loop: String(conditions.loop),
    value: distanceText(conditions.distanceTargeted, conditions.distanceInput),
  });
  return (
    <ValueChip name={label} usage={t("distanceUsage")} disclosure={disclosure} changed={changed} label={label}>
      <DistanceSetting conditions={conditions} />
    </ValueChip>
  );
}

/** 旅程の線（横の帯の札と印の間）。終わりがまだ無いときは破線にする。最小の幅を持たせない（狭い画面では札と印だけで帯の箱が埋まるので、線の側が縮む）。 */
function Leg({ pending = false }: { pending?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn("h-0 flex-1 border-t-2", pending ? "border-dashed border-muted" : "border-border")}
    />
  );
}

/** 周回の終わりの印（出発地へ戻る）。 */
function LoopEndMark() {
  return (
    <span
      aria-hidden="true"
      className="relative inline-flex size-mark flex-none items-center justify-center rounded-full bg-surface text-muted"
    >
      <LoopRouteIcon size={16} />
    </span>
  );
}

/** 経由地の件数の丸。2件以上は重ねた形にする（件数で幅を変えない）。 */
function WaypointCountMark({ count }: { count: number }) {
  return (
    <span aria-hidden="true" className="relative inline-flex size-mark flex-none">
      {count >= 2 && (
        <span className="absolute inset-0 translate-x-0.75 -translate-y-0.75 rounded-full border border-border bg-surface" />
      )}
      <span className="text-caption relative inline-flex size-full items-center justify-center rounded-full border border-border bg-surface font-semibold tabular-nums">
        {count}
      </span>
    </span>
  );
}

/** 地点の一覧の、周回の間の押せない終点の行「出発地へ戻る」。 */
export function LoopEndRow() {
  const t = useTranslations("route.pointList");
  return (
    <li className={cn("relative flex min-h-row items-center gap-2", POINT_ROW_FRAME)}>
      <LoopEndMark />
      <span className={cn(textVariants({ variant: "body" }), "text-muted min-w-0 flex-auto truncate")}>
        {t("backToOrigin")}
      </span>
    </li>
  );
}

/** 縦の旅程の線。地点の一覧の印の列の中ほどを、出発の印から終わりの印まで通す（一覧が位置の基準で、印が線の上に描かれる）。 */
export function ItineraryLine() {
  return (
    <span
      aria-hidden="true"
      className="absolute top-[calc(var(--spacing-row)/2)] bottom-[calc(var(--spacing-row)/2)] left-[calc(var(--spacing-row-edge)+var(--spacing-mark)/2)] w-0.5 -translate-x-1/2 bg-border"
    />
  );
}

/** 縦の旅程の、経由地の行を畳んだ「経由地 {count}件」の1行（スマホの小の段）。 */
export function FoldedWaypointsRow({ count }: { count: number }) {
  const t = useTranslations("route.pointList");
  return (
    <li className={cn("flex min-h-row items-center gap-2", POINT_ROW_FRAME)}>
      <WaypointCountMark count={count} />
      <span className={textVariants({ variant: "body" })}>{t("waypointCount", { count: String(count) })}</span>
    </li>
  );
}

interface ClosedItineraryProps {
  ride: ItineraryRide;
  conditions: DistanceConditions & Pick<GenerationConditionsState, "waypoints" | "destination">;
  originLocated: boolean;
  /** 経由地の丸を押した（経由地の行を見せる段へ上げる）。 */
  onOpenWaypoints: () => void;
  /** 表示中の候補を作ったときから変えた条件。札に出る欄を注意の色にする（候補の板）。 */
  changedConditions?: readonly ComparedField[];
}

/**
 * スマホの板の閉じた段の旅程: 出発の印・出発時刻 → 巡航速度・距離 → 経由地の件数 → 終わりの印を横の1本の線に並べる。経由地の名前は
 * 出さず件数の丸1つにするので、経由地の数と名前の長さで帯の幅と高さは変わらない。
 */
export function ClosedItinerary({
  ride,
  conditions,
  originLocated,
  onOpenWaypoints,
  changedConditions = [],
}: ClosedItineraryProps) {
  const t = useTranslations("route.pointList");
  const { loop, waypoints, destination } = conditions;
  const pending = !loop && destination === null;
  const changed = (field: ComparedField) => (changedConditions.includes(field) ? CONDITIONS_DIRTY_TEXT : undefined);
  return (
    <div className="flex items-center gap-0.5">
      <PointMark role="origin" originLocated={originLocated} size="mark" />
      {ride.departure(false, changed("startTime"))}
      <Leg />
      {ride.speed(false, changed("assumedSpeedKmh"))}
      <DistanceChip conditions={conditions} disclosure={false} changed={changed("distanceKm")} />
      <Leg pending={pending} />
      {waypoints.length > 0 && (
        <>
          <Button
            variant="ghost"
            size="bare"
            className="rounded-full"
            aria-label={t("waypointCount", { count: String(waypoints.length) })}
            onClick={onOpenWaypoints}
            usage={t("waypointCountUsage")}
          >
            <WaypointCountMark count={waypoints.length} />
          </Button>
          <Leg pending={pending} />
        </>
      )}
      {loop ? (
        <LoopEndMark />
      ) : (
        <PointMark
          role="destination"
          originLocated={originLocated}
          size="mark"
          className={cn(pending && "opacity-40")}
        />
      )}
    </div>
  );
}
