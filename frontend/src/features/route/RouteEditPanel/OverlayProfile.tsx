"use client";

import { useTranslations } from "next-intl";
import { Fragment, useMemo } from "react";

import ProfileChart, { ProfileBand } from "@/features/route/ProfileChart/ProfileChart";
import {
  areaUnder,
  heightScale,
  PROFILE_VIEW_HEIGHT,
  PROFILE_VIEW_WIDTH,
  useProfileScale,
} from "@/features/route/ProfileChart/profileScale";
import { SpotMarks } from "@/features/route/ProfileChart/SpotMarks";
import { burdenColor } from "@/features/route/RouteOutcome/CandidateCardFigures";
import type { EditOption, RouteEditPanelProps } from "@/features/route/useRouteEdit";
import type { RouteResults } from "@/features/route/useRouteResults";
import { cn } from "@/lib/cn";
import { valueAt } from "@/lib/mapDisplay/interpolation";
import { stretchesBetween } from "@/lib/routeDistance";
import type { RouteCandidate } from "@/types/route";
import {
  overlayLines,
  overlayLoads,
  overlaySpans,
  overlayWidth,
  overlayX,
  type OverlayPoint,
} from "@/features/route/routeOverlay";

/** 標高の図の高さと、線の上下に空ける余白（描画の縦座標）。上は、線の頂に置く難所の印が収まるだけ空ける。 */
const HEIGHT = "3.625rem";
const TOP = 22;
const BOTTOM = PROFILE_VIEW_HEIGHT - 12;
/** 負荷の帯の1段の高さと、もう1本と負荷が同じ所の太さ（px）。差のある所だけを太くして目立たせる。 */
const LOAD_HEIGHT = 6;
const LOAD_SAME = 2;

interface OverlayProfileProps extends Pick<RouteEditPanelProps, "spots" | "focus" | "onFocus"> {
  /** 今のルートと、選んでいる候補。 */
  now: RouteCandidate;
  chosen: EditOption;
  segment: Pick<RouteResults, "selectedRouteSegment" | "selectSegment">;
}

/**
 * 選んでいる候補と今の道を1枚に重ねるグラフ。同じ道を通る所は2本の標高の線を重ね、道の違う所だけ分かれる。その下に、負荷の色の帯を
 * 同じ横の位置で1本ずつ置く。難所は候補の線の上に種類の印で置き、押すと名前を出す。
 */
export function OverlayProfile({ now, chosen, spots, focus, onFocus, segment }: OverlayProfileProps) {
  const t = useTranslations("route");
  const alone = chosen.shape.current === now;
  const { spans, width, wholes, parts, lines, ghosts, loads, low, high } = useMemo(() => {
    const { route: next, loKm, hiKm } = chosen.range;
    const spans = overlaySpans(chosen.spans);
    const wholes = stretchesBetween(next.segments, loKm, hiKm)
      .map(({ segment }) => segment)
      .filter(({ point_distances_m: along }) => along !== null);
    const lines = overlayLines(spans, "after", next);
    const ghosts = alone ? [] : overlayLines(spans, "before", now);
    const heights = [...lines, ...ghosts].flatMap(({ points }) => points.map(([, height]) => height));
    return {
      spans,
      width: overlayWidth(spans),
      wholes,
      // 図の土台（なぞって地点を選ぶ）は区間の点ごとの道のりで横の位置を決めるので、道のりを重ねた横軸の位置へ置き換える。
      parts: wholes.map((whole) => ({
        ...whole,
        point_distances_m: whole.point_distances_m!.map(
          (m) => overlayX(spans, Math.min(hiKm, Math.max(loKm, m / 1000))) * 1000,
        ),
      })),
      lines,
      ghosts,
      loads: overlayLoads(spans, alone ? null : now, next, ({ penalty }, secondsPerKm) =>
        burdenColor(penalty, secondsPerKm),
      ),
      low: Math.min(...heights),
      high: Math.max(...heights),
    };
  }, [now, chosen, alone]);
  const scale = useProfileScale(parts, 0, null);
  const picked = segment.selectedRouteSegment;
  const part = picked === null ? undefined : parts[wholes.indexOf(picked.segment)];

  if (parts.length === 0 || width <= 0 || lines.length === 0) return null;
  const xOf = (km: number) => (km / width) * PROFILE_VIEW_WIDTH;
  const yOf = heightScale({ min: low, max: high }, TOP, BOTTOM);
  const pointsOf = (points: readonly OverlayPoint[]) => points.map(([x, h]) => `${xOf(x)},${yOf(h)}`);
  const stops = lines.flatMap(({ points }) => points);
  const apart = spans.filter(({ same }) => !same);
  const lanes = [
    { side: "after", label: chosen.name, tone: "text-accent-text" },
    ...(alone ? [] : [{ side: "before", label: t("edit.current"), tone: "text-foreground" }]),
  ];

  return (
    <div className="text-caption grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1 leading-none tabular-nums">
      <div className="flex flex-col justify-between self-stretch py-1 text-right text-muted">
        {(Math.round(high) > Math.round(low) ? [high, low] : [high]).map((height) => (
          <span key={height}>{Math.round(height)}m</span>
        ))}
      </div>
      <div className="relative">
        <ProfileChart
          scale={scale}
          label={t("profile.chart")}
          usage={t("edit.chartUsage")}
          height={HEIGHT}
          selected={picked === null || part === undefined ? null : { ...picked, segment: part }}
          onSelect={(hit) =>
            segment.selectSegment({ ...hit, segment: wholes[parts.findIndex((part) => part === hit.segment)] })
          }
        >
          {apart.map(({ x, width }) => (
            <ProfileBand key={x} from={xOf(x)} to={xOf(x + width)} min={3} className="fill-current text-accent-bg" />
          ))}
          {lines.map(({ same, points }, index) => (
            <polygon
              key={index}
              points={areaUnder(pointsOf(points), PROFILE_VIEW_HEIGHT)}
              className={cn("fill-current", same && !alone ? "text-muted" : "text-accent")}
              opacity={0.2}
            />
          ))}
          {[
            // 重なる所は、今の道の太い線の上に候補の細い線を載せて、両方が見えるようにする。
            ...ghosts.map(({ same, points }) => ({ points, tone: "text-foreground", thick: same ? 6 : 2.5 })),
            ...lines.map(({ points }) => ({ points, tone: "text-accent", thick: 2.5 })),
          ].map(({ points, tone, thick }, index) => (
            <polyline
              key={index}
              points={pointsOf(points).join(" ")}
              fill="none"
              className={cn("stroke-current", tone)}
              strokeWidth={thick}
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </ProfileChart>
        <SpotMarks
          spots={spots}
          focus={focus}
          onFocus={onFocus}
          ratioOf={(km) => overlayX(spans, km) / width}
          yAt={(ratio) => yOf(valueAt({ base: 1, stops }, ratio * width))}
        />
      </div>
      {lanes.map(({ side, label, tone }) => (
        <Fragment key={side}>
          <span className={cn("text-right font-bold whitespace-nowrap", tone)}>{label}</span>
          <svg
            viewBox={`0 0 ${PROFILE_VIEW_WIDTH} ${LOAD_HEIGHT}`}
            preserveAspectRatio="none"
            className="block w-full"
            style={{ height: LOAD_HEIGHT }}
            shapeRendering="crispEdges"
            aria-hidden="true"
          >
            {loads
              .filter((block) => block.side === side)
              .map(({ x, width: length, color, differs }) => {
                const height = differs ? LOAD_HEIGHT : LOAD_SAME;
                return (
                  <rect
                    key={x}
                    x={xOf(x)}
                    y={(LOAD_HEIGHT - height) / 2}
                    width={xOf(length)}
                    height={height}
                    fill={color}
                  />
                );
              })}
          </svg>
        </Fragment>
      ))}
    </div>
  );
}
