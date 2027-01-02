"use client";

import { useTranslations } from "next-intl";

import { cn } from "@/lib/cn";
import { DISTANCE_SHOWN, formatMetric } from "@/lib/numberFormat";
import type { RouteCandidate } from "@/types/route";

type RoadKind = RouteCandidate["road_kinds"][number]["kind"];

const ROAD_KIND_COLOR = {
  main: "bg-road-main",
  local: "bg-road-local",
  path: "bg-road-path",
} as const satisfies Record<RoadKind, string>;

/** 凡例の色の四角。 */
export function Swatch({ className }: { className: string }) {
  return <span aria-hidden="true" className={cn("mr-1 inline-block size-2 rounded-xs", className)} />;
}

/** ルートの道の内訳。種類ごとの長さの割合の横棒1本と、種類と長さの凡例。足すとルートの長さになる。 */
export function RoadKindBar({ kinds }: { kinds: RouteCandidate["road_kinds"] }) {
  const t = useTranslations("route.profile.roadKind");
  const ridden = kinds.filter(({ distance_km }) => distance_km > 0);
  if (ridden.length === 0) return null;
  return (
    <div className="flex flex-col gap-0.5 px-0.5 pt-1 text-caption text-muted-strong">
      <div aria-hidden="true" className="flex h-1.5 gap-0.5 overflow-hidden rounded-full">
        {ridden.map(({ kind, distance_km }) => (
          <span key={kind} className={ROAD_KIND_COLOR[kind]} style={{ flex: distance_km }} />
        ))}
      </div>
      <div className="flex flex-wrap justify-between gap-x-3 whitespace-nowrap tabular-nums">
        {ridden.map(({ kind, distance_km }) => (
          <span key={kind}>
            <Swatch className={ROAD_KIND_COLOR[kind]} />
            {t(kind)} {formatMetric(DISTANCE_SHOWN, distance_km)}
          </span>
        ))}
      </div>
    </div>
  );
}
