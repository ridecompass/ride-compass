"use client";

import { useTranslations } from "next-intl";
import { Fragment, useMemo } from "react";

import { HardSpotMark } from "@/components/HardSpotMark/HardSpotMark";
import { Button } from "@/components/ui/Button/Button";
import ProfileChart, { ProfileBand } from "@/features/route/ProfileChart/ProfileChart";
import {
  areaUnder,
  heightScale,
  PROFILE_VIEW_HEIGHT,
  PROFILE_VIEW_WIDTH,
  useProfileScale,
} from "@/features/route/ProfileChart/profileScale";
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
import { useHardSpotWords } from "@/features/route/RouteEditPanel/useHardSpotWords";

/** 標高の図の高さと、線の上下に空ける余白（描画の縦座標）。上は、線の頂に置く難所の印が収まるだけ空ける。 */
const HEIGHT = "3.625rem";
const TOP = 22;
const BOTTOM = PROFILE_VIEW_HEIGHT - 12;
/** 難所の印の径（px）と、印が重ならないように空ける幅（図の幅に対する割合）。 */
const MARK_PX = 20;
const MARK_GAP = 0.08;
/** 負荷の帯の1段の高さと、もう1本と負荷が同じ所の太さ（px）。差のある所だけを太くして目立たせる。 */
const LOAD_HEIGHT = 6;
const LOAD_SAME = 2;

/** 左から並んだ位置`at`（0〜1）を、間が`MARK_GAP`より狭ければ右へずらし、右の端を越えた分は左へ詰める。入りきらない数なら等間隔に並べる。 */
function spread(at: readonly number[]): number[] {
  const gap = Math.min(MARK_GAP, 1 / at.length);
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
 * 同じ横の位置で1本ずつ置く。難所は候補の線の上に種類の印で置き、押すと名前を出す。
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
  const stops = lines.flatMap(({ points }) => points);
  const marks = spread(spots.map(({ start_km, end_km }) => at((start_km + end_km) / 2) / width)).map((ratio, index) => {
    const { name, amount } = wordsOf(spots[index]);
    return { name, amount, kind: spots[index].kind, ratio, y: yOf(valueAt({ base: 1, stops }, ratio * width)) };
  });
  const focused = focus === null ? undefined : marks.at(focus);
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
        {marks.map(({ name, amount, kind, ratio, y }, index) => (
          <Button
            key={index}
            variant="ghost"
            size="bare"
            className="absolute size-6 -translate-1/2 justify-center rounded-full border-0"
            style={{ left: `${ratio * 100}%`, top: `${(y / PROFILE_VIEW_HEIGHT) * 100}%` }}
            aria-label={`${name} ${amount}`}
            aria-pressed={focus === index}
            onClick={() => onFocus(index)}
            usage={t("edit.spotUsage")}
          >
            <HardSpotMark kind={kind} size={MARK_PX} pressed={focus === index} />
          </Button>
        ))}
        {focused !== undefined && (
          // 印に重ならないよう、印が図の下寄りなら上の端に、上寄りなら下の端に出す。横は、図からはみ出さないように寄せる。
          <p
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute m-0 rounded-sm bg-surface px-1.5 py-1 whitespace-nowrap shadow-float",
              focused.y > PROFILE_VIEW_HEIGHT / 2 ? "top-0" : "bottom-0",
            )}
            style={{ left: `${focused.ratio * 100}%`, transform: `translateX(-${focused.ratio * 100}%)` }}
          >
            <span className="font-bold">{focused.name}</span> {focused.amount}
          </p>
        )}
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
