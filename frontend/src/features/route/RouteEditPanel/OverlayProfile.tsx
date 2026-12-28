"use client";

import { useTranslations } from "next-intl";
import { Fragment, useMemo } from "react";

import { PopupMarkNumber } from "@/components/MapPopup/MapPopupParts";
import { Button } from "@/components/ui/Button/Button";
import ProfileChart from "@/features/route/ProfileChart/ProfileChart";
import { PROFILE_VIEW_HEIGHT, PROFILE_VIEW_WIDTH, useProfileScale } from "@/features/route/ProfileChart/profileScale";
import { burdenColor } from "@/features/route/RouteOutcome/CandidateCardFigures";
import type { RouteResults } from "@/features/route/useRouteResults";
import { cn } from "@/lib/cn";
import palette from "@/types/generated/palette.json";
import type { HardSpot, RoadSpan, RouteCandidate, RouteSegmentDetail } from "@/types/route";
import {
  overlayLines,
  overlayLoads,
  overlaySpans,
  overlayWidth,
  overlayX,
  type OverlayPoint,
} from "@/features/route/routeOverlay";
import { useHardSpotWords } from "@/features/route/RouteEditPanel/useHardSpotWords";

const HEIGHT = "4.5rem";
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

interface OverlayProfileProps {
  name: string;
  /** 今のルートと選んでいる候補と、見比べる範囲の道の対応。 */
  now: RouteCandidate;
  next: RouteCandidate;
  roads: readonly RoadSpan[];
  /** 選んでいる候補の難所。 */
  spots: readonly HardSpot[];
  focus: number | null;
  onFocus: (index: number) => void;
  segment: Pick<RouteResults, "selectedRouteSegment" | "selectSegment">;
}

/**
 * 選んでいる候補と今の道を1枚に重ねるグラフ。同じ道を通る所は2本の標高の線を重ね、道の違う所だけ分かれる。その下に、負荷の色の帯を
 * 同じ横の位置で1本ずつ置く。難所の番号を押すと、何の難所かを出す。
 */
export function OverlayProfile({ name, now, next, roads, spots, focus, onFocus, segment }: OverlayProfileProps) {
  const t = useTranslations("route.edit");
  const wordsOf = useHardSpotWords();
  const alone = now === next;
  const { spans, width, parts, originals, lines, ghosts, loads, low, high } = useMemo(() => {
    const spans = overlaySpans(roads);
    const [loKm, hiKm] = [roads[0].after[0], roads[roads.length - 1].after[1]];
    // 図の土台（なぞって地点を選ぶ）は区間の点ごとの道のりで横の位置を決めるので、道のりを重ねた横軸の位置へ置き換える。
    const originals = new Map<RouteSegmentDetail, RouteSegmentDetail>();
    for (const whole of next.segments) {
      const along = whole.point_distances_m;
      if (along === null || along[along.length - 1] / 1000 <= loKm || along[0] / 1000 >= hiKm) continue;
      const part = {
        ...whole,
        point_distances_m: along.map((m) => overlayX(spans, Math.min(hiKm, Math.max(loKm, m / 1000))) * 1000),
      };
      originals.set(part, whole);
    }
    const lines = overlayLines(spans, "after", next);
    const ghosts = alone ? [] : overlayLines(spans, "before", now);
    const heights = [...lines, ...ghosts].flatMap(({ points }) => points.map(([, height]) => height));
    return {
      spans,
      width: overlayWidth(spans),
      parts: [...originals.keys()],
      originals,
      lines,
      ghosts,
      loads: overlayLoads(spans, alone ? null : now, next, ({ penalty }, secondsPerKm) =>
        burdenColor(penalty, secondsPerKm),
      ),
      low: Math.min(...heights),
      high: Math.max(...heights),
    };
  }, [now, next, roads, alone]);
  const scale = useProfileScale(parts, 0, null);
  const picked = segment.selectedRouteSegment;
  const part = picked === null ? undefined : [...originals].find(([, whole]) => whole === picked.segment)?.[0];

  const xOf = (km: number) => (width > 0 ? (km / width) * PROFILE_VIEW_WIDTH : 0);
  const yOf = (height: number) =>
    high > low ? BOTTOM - ((height - low) / (high - low)) * (BOTTOM - TOP) : (TOP + BOTTOM) / 2;
  const pointsOf = (points: readonly OverlayPoint[]) => points.map(([x, h]) => `${xOf(x)},${yOf(h)}`).join(" ");
  const at = (km: number) => overlayX(spans, km);
  const marks = spread(
    spots.map(({ start_km, end_km }) => at((start_km + end_km) / 2) / width),
    MARK_GAP,
  );
  const apart = spans.filter(({ same }) => !same);
  const words = spots.map(wordsOf);
  const focused = focus === null ? undefined : spots[focus];
  if (parts.length === 0 || width <= 0 || lines.length === 0) return null;
  const lanes = [
    { side: "after", label: name, tone: "text-accent-text" },
    ...(alone ? [] : [{ side: "before", label: t("current"), tone: "text-foreground" }]),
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
                  usage={t("spotUsage")}
                >
                  <PopupMarkNumber number={index + 1} />
                </Button>
              ))}
            </div>
          </>
        )}
        <span className="self-start text-muted">{t("height")}</span>
        <ProfileChart
          scale={scale}
          label={t("chart")}
          usage={t("chartUsage")}
          height={HEIGHT}
          selected={picked === null || part === undefined ? null : { ...picked, segment: part }}
          onSelect={(hit) => segment.selectSegment({ ...hit, segment: originals.get(hit.segment) ?? hit.segment })}
          valueTicks={(Math.round(high) > Math.round(low) ? [high, low] : [high]).map((height) => ({
            y: yOf(height),
            label: `${Math.round(height)}m`,
          }))}
        >
          {focused !== undefined && (
            <rect
              x={xOf(at(focused.start_km))}
              width={Math.max(4, xOf(at(focused.end_km)) - xOf(at(focused.start_km)))}
              height={PROFILE_VIEW_HEIGHT}
              fill={palette.semantic.inspected}
              opacity={0.25}
            />
          )}
          {apart.map((span) => (
            <rect
              key={span.x}
              x={xOf(span.x)}
              width={Math.max(3, xOf(span.width))}
              height={PROFILE_VIEW_HEIGHT}
              className="fill-current text-accent-bg"
            />
          ))}
          {lines.map(({ same, points }, index) => (
            <polygon
              key={index}
              points={`${xOf(points[0][0])},${PROFILE_VIEW_HEIGHT} ${pointsOf(points)} ${xOf(points[points.length - 1][0])},${PROFILE_VIEW_HEIGHT}`}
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
              points={pointsOf(points)}
              fill="none"
              className={cn("stroke-current", tone)}
              strokeWidth={thick}
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </ProfileChart>
        <span className="leading-none text-muted">{t("load")}</span>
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
