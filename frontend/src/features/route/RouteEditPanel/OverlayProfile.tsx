"use client";

import { useTranslations } from "next-intl";
import { Fragment, useMemo } from "react";

import { PopupMarkNumber } from "@/components/MapPopup/MapPopupParts";
import { Button } from "@/components/ui/Button/Button";
import ProfileChart, { ProfileBand } from "@/features/route/ProfileChart/ProfileChart";
import {
  areaUnder,
  ELEVATION_HEIGHT,
  heightScale,
  PROFILE_VIEW_HEIGHT,
  PROFILE_VIEW_WIDTH,
  useProfileScale,
} from "@/features/route/ProfileChart/profileScale";
import { burdenColor } from "@/features/route/RouteOutcome/CandidateCardFigures";
import type { EditOption, RouteEditPanelProps } from "@/features/route/useRouteEdit";
import type { RouteResults } from "@/features/route/useRouteResults";
import { cn } from "@/lib/cn";
import { stretchesBetween } from "@/lib/routeDistance";
import palette from "@/types/generated/palette.json";
import type { RouteCandidate } from "@/types/route";
import {
  overlayLines,
  overlayLoads,
  overlaySpans,
  overlayWidth,
  overlayX,
  type OverlayPoint,
} from "@/features/route/routeOverlay";
import { useHardSpotWords } from "@/features/route/RouteEditPanel/useHardSpotWords";

/** 標高の線の上下に空ける余白（描画の縦座標）。 */
const TOP = 10;
const BOTTOM = PROFILE_VIEW_HEIGHT - 10;
/** 番号が重ならないように空ける幅（図の幅に対する割合）。 */
const MARK_GAP = 0.075;
/** 負荷の帯の1段の高さと、もう1本と負荷が同じ所の太さ（px）。差のある所だけを太くして目立たせる。 */
const LOAD_HEIGHT = 16;
const LOAD_SAME = 4;

/** 左から並んだ位置`at`（0〜1）を、間が`gap`より狭ければ右へずらし、右の端を越えた分は左へ詰める。 */
function spread(at: readonly number[], gap: number): number[] {
  const placed = at.map((v) => Math.max(gap / 2, v));
  for (let i = 1; i < placed.length; i++) placed[i] = Math.max(placed[i], placed[i - 1] + gap);
  let right = 1 - gap / 2;
  for (let i = placed.length - 1; i >= 0; i--) {
    placed[i] = Math.min(placed[i], right);
    right = placed[i] - gap;
  }
  return placed;
}

interface OverlayProfileProps extends Pick<RouteEditPanelProps, "spots" | "focus" | "onFocus"> {
  /** 今のルートと、選んでいる候補。 */
  now: RouteCandidate;
  chosen: EditOption;
  segment: Pick<RouteResults, "selectedRouteSegment" | "selectSegment">;
}

/**
 * 選んでいる候補と今の道を1枚に重ねるグラフ。同じ道を通る所は2本の標高の線を重ね、道の違う所だけ分かれる。その下に、負荷の色の帯を
 * 同じ横の位置で1本ずつ置く。難所の番号を押すと、何の難所かを出す。
 */
export function OverlayProfile({ now, chosen, spots, focus, onFocus, segment }: OverlayProfileProps) {
  const t = useTranslations("route");
  const wordsOf = useHardSpotWords();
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
  const at = (km: number) => overlayX(spans, km);
  const marks = spread(
    spots.map(({ start_km, end_km }) => at((start_km + end_km) / 2) / width),
    MARK_GAP,
  );
  const apart = spans.filter(({ same }) => !same);
  const words = spots.map(wordsOf);
  const focused = focus === null ? undefined : spots[focus];
  const lanes = [
    { side: "after", label: chosen.name, tone: "text-accent-text" },
    ...(alone ? [] : [{ side: "before", label: t("edit.current"), tone: "text-foreground" }]),
  ];

  return (
    <div className="text-caption flex flex-col gap-1 tabular-nums">
      {spots.length > 0 && (
        <p className="m-0 flex min-h-5 items-center justify-end gap-1 font-bold whitespace-nowrap" role="status">
          {focus !== null && focused !== undefined && (
            <>
              <PopupMarkNumber number={focus + 1} />
              {words[focus].name} {words[focus].amount}
            </>
          )}
        </p>
      )}
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1">
        {spots.length > 0 && (
          <>
            <span />
            <div className="relative h-7">
              {words.map((word, index) => (
                <Button
                  key={index}
                  variant="ghost"
                  size="bare"
                  className={cn(
                    "absolute top-0 size-7 -translate-x-1/2 justify-center rounded-full",
                    focus === index && "bg-accent-bg ring-2 ring-accent",
                  )}
                  style={{ left: `${marks[index] * 100}%` }}
                  aria-label={`${index + 1} ${word.name} ${word.amount}`}
                  aria-pressed={focus === index}
                  onClick={() => onFocus(index)}
                  usage={t("edit.spotUsage")}
                >
                  <PopupMarkNumber number={index + 1} />
                </Button>
              ))}
            </div>
          </>
        )}
        <span className="self-start text-muted">{t("segment.tab.elevation")}</span>
        <ProfileChart
          scale={scale}
          label={t("profile.chart")}
          usage={t("edit.chartUsage")}
          height={ELEVATION_HEIGHT}
          selected={picked === null || part === undefined ? null : { ...picked, segment: part }}
          onSelect={(hit) =>
            segment.selectSegment({ ...hit, segment: wholes[parts.findIndex((part) => part === hit.segment)] })
          }
          valueTicks={(Math.round(high) > Math.round(low) ? [high, low] : [high]).map((height) => ({
            y: yOf(height),
            label: `${Math.round(height)}m`,
          }))}
        >
          {focused !== undefined && (
            <ProfileBand
              from={xOf(at(focused.start_km))}
              to={xOf(at(focused.end_km))}
              min={4}
              fill={palette.semantic.inspected}
              opacity={0.25}
            />
          )}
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
        <span className="leading-none text-muted">{t("figures.burden")}</span>
        <span />
        {lanes.map(({ side, label, tone }) => (
          <Fragment key={side}>
            <span className={cn("inline-flex items-center gap-1 font-bold whitespace-nowrap", tone)}>
              <span className="h-1 w-3 rounded-full bg-current" aria-hidden="true" />
              {label}
            </span>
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
    </div>
  );
}
