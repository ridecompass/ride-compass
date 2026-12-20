"use client";

import { useTranslations } from "next-intl";
import { useMemo, useRef, useState } from "react";

import ProfileChart, { useSvgId } from "@/features/route/ProfileChart/ProfileChart";
import ProfileOverview from "@/features/route/ProfileChart/ProfileOverview";
import {
  PROFILE_VIEW_HEIGHT,
  PROFILE_VIEW_WIDTH,
  profileTextClass,
  selectedPoint,
} from "@/features/route/ProfileChart/profileScale";
import { useProfileZoom } from "@/features/route/ProfileChart/useProfileZoom";
import { SectionOnMapButton, type SectionOnMap } from "@/features/route/SegmentDetail/SegmentDetail";
import type { CostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { useIsomorphicLayoutEffect } from "@/hooks/useIsomorphicLayoutEffect";
import { cn } from "@/lib/cn";
import { costAxisColor, costAxisLabel, formatPenalty } from "@/lib/routePenalty";
import { vocabulary } from "@/types/generated/vocabulary";
import type { PenaltyBreakdown, PinRole, RouteSegmentDetail, SelectedRouteSegment } from "@/types/route";

import BurdenChipRow from "./BurdenChipRow";
import { burdenChips, climbSlopes, lensLevel, levelShade } from "./burdenProfile";
import { distanceTicks } from "./distanceTicks";
import { ELEVATION_LAYER, layerLine, layerValueAtKm } from "./profileLayers";

/** 標高の図の高さ。結果の詳細と走行中の地図の下のどちらでも、地図と候補を広く残すよう低くする。 */
const ELEVATION_HEIGHT = "4.5rem";
const BAND_HEIGHT = "0.6rem";
/** 標高の線の上下に空ける余白（描画の縦座標）。最高・最低の点が枠に貼り付かないようにする。 */
const LINE_TOP = 12;
const LINE_BOTTOM = PROFILE_VIEW_HEIGHT - 8;
const CLIMB_AXIS_ID = vocabulary.climbAxisId;

interface RouteProfileProps {
  segments: readonly RouteSegmentDetail[];
  /** 費用の軸の名前・色・レンズの段。 */
  catalog: CostAxisCatalog;
  /** ルート全体の代償の内訳（RouteCandidate.penalty）。札と負荷の合計に出す。 */
  penalty: PenaltyBreakdown;
  /** ルートの登りの合計（m）。無ければnull。 */
  elevationGainM: number | null;
  /** 題・獲得標高・負荷の合計の見出しの行を出すか。外の見出し（畳む操作の行）が同じものを出すときはfalse。 */
  heading?: boolean;
  selected: SelectedRouteSegment | null;
  /** なぞる・押して離すと、その地点の区間を選ぶ。無ければ見るだけの図にする。 */
  onSelect?: (selection: SelectedRouteSegment | null) => void;
  /** 地点を選んでいる間に見出しの右に出す「区間を地図に表示」。無ければ出さない。 */
  segmentOnMap?: SectionOnMap;
  /** 走行中の現在地のルートの上の距離。 */
  progressKm?: number | null;
  /** 置いた経由地を通る所のルートの上の距離（置いた順）。 */
  waypointKms: readonly number[];
  /** ルートの上の距離を通る見込みの時刻（ms）を返す関数。あれば経由地の印に着く時刻を添える。 */
  arrivalClock: ((km: number) => number) | null;
  /** 走行中の地図の下の図。文字と標高の図を大きくする。 */
  riding?: boolean;
  /** 横軸の右端の距離（区間の点ごとの道のりで測った、一番長い候補の長さ）と、このルートの終わりの地図のピンの役。無ければ横軸は
   * このルートの長さ。このルートがそれより短いとき、終わりにピンと縦の線を置き、その先の地を切って、空きをデータの欠けに見せない。 */
  longest?: { km: number; endRole: PinRole } | null;
}

/** 標高と負荷のグラフ。上から、負荷の札の行、標高の図（登坂を出しているときは坂を登坂の軸の色で塗る）、登坂以外の出している軸ごとの
 * 濃淡の帯、距離の目盛りを同じ横軸で並べる。選んだ地点の中身は地図の区間の小窓が出す。横軸を広げている間は、目盛りの下に全体の帯を
 * 出す（広げ方は`features/route/ProfileChart/useProfileZoom.ts: useProfileZoom`）。 */
export default function RouteProfile({
  segments,
  catalog,
  penalty,
  elevationGainM,
  heading = true,
  selected,
  onSelect,
  segmentOnMap,
  progressKm = null,
  waypointKms,
  arrivalClock,
  riding = false,
  longest = null,
}: RouteProfileProps) {
  const tp = useTranslations("route.profile");
  const { scale, zoomed, setView, bindContainer, pinchHandlers } = useProfileZoom(segments, longest?.km ?? 0, selected);
  const elevation = useMemo(() => layerLine(scale.columns, ELEVATION_LAYER), [scale]);
  const { chips, initiallyShown } = useMemo(() => burdenChips(penalty.axis_seconds), [penalty]);
  // 出す軸は候補ごとに選び直す（別の候補を選ぶと、その候補の1分以上の軸へ戻す）。
  const [choice, setChoice] = useState<{ penalty: PenaltyBreakdown; ids: readonly string[] } | null>(null);
  const shown = choice?.penalty === penalty ? choice.ids : initiallyShown;
  const toggle = (axisId: string) =>
    setChoice({
      penalty,
      ids: shown.includes(axisId) ? shown.filter((id) => id !== axisId) : [...shown, axisId],
    });
  const slopes = useMemo(
    () => (shown.includes(CLIMB_AXIS_ID) ? climbSlopes(scale.columns, CLIMB_AXIS_ID, elevation.runs) : []),
    [shown, scale, elevation],
  );
  const bands = chips
    .filter(({ axisId }) => axisId !== CLIMB_AXIS_ID && shown.includes(axisId))
    .flatMap(({ axisId }) => {
      const axis = catalog.axes.find((entry) => entry.axisId === axisId);
      return axis === undefined ? [] : [axis];
    });
  const textClass = profileTextClass(riding);
  const clipId = useSvgId();

  const range = elevation.range;
  const yOf = (value: number) =>
    range === null || range.max <= range.min
      ? (LINE_TOP + LINE_BOTTOM) / 2
      : LINE_BOTTOM - ((value - range.min) / (range.max - range.min)) * (LINE_BOTTOM - LINE_TOP);
  const unit = ELEVATION_LAYER.draw.unit;
  const valueTicks =
    range === null
      ? []
      : [
          { y: yOf(range.max), label: `${Math.round(range.max)}${unit}` },
          { y: yOf(range.min), label: `${Math.round(range.min)}${unit}` },
        ];
  const progressValue = progressKm === null ? null : layerValueAtKm(scale.columns, elevation.runs, progressKm);
  const climbColor = costAxisColor(catalog, CLIMB_AXIS_ID);
  /** 標高の線と面と、面のうち坂の範囲を登坂の色で塗ったもの（`xOf`の横座標で描く。`key`は切り抜きの名前を図ごとに分ける）。 */
  const elevationShape = (xOf: (km: number) => number, key: string) =>
    elevation.runs.map((run, index) => {
      const points = run.map((point) => `${xOf(point.km)},${yOf(point.value)}`).join(" ");
      const area = `${xOf(run[0].km)},${PROFILE_VIEW_HEIGHT} ${points} ${xOf(run[run.length - 1].km)},${PROFILE_VIEW_HEIGHT}`;
      const clip = `${clipId}-${key}-${index}`;
      return (
        <g key={index}>
          <polygon points={area} className="fill-current text-muted-strong" opacity={0.2} />
          {slopes.length > 0 && (
            <>
              <clipPath id={clip}>
                <polygon points={area} />
              </clipPath>
              <g clipPath={`url(#${clip})`} data-climb-slopes>
                {slopes.map((slope) => (
                  <rect
                    key={slope.startKm}
                    x={xOf(slope.startKm)}
                    y={0}
                    width={xOf(slope.endKm) - xOf(slope.startKm)}
                    height={PROFILE_VIEW_HEIGHT}
                    fill={climbColor}
                    opacity={0.75}
                  />
                ))}
              </g>
            </>
          )}
          <polyline
            points={points}
            fill="none"
            className="stroke-current text-foreground"
            strokeWidth={1.75}
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        </g>
      );
    });
  const focusKm = selectedPoint(scale.columns, selected)?.km ?? null;
  const focusSlope =
    focusKm === null ? undefined : slopes.find((slope) => slope.startKm <= focusKm && focusKm <= slope.endKm);

  // 目盛りの札は、段の幅と字の大きさから札の幅を見積もって重ならないように置く。幅と字の大きさは描いてから測る。
  const axisRef = useRef<HTMLDivElement>(null);
  const [axisBox, setAxisBox] = useState({ widthPx: 0, fontPx: 0 });
  useIsomorphicLayoutEffect(() => {
    const row = axisRef.current;
    if (!row) return;
    const measure = () => {
      const next = { widthPx: row.clientWidth, fontPx: parseFloat(getComputedStyle(row).fontSize) || 0 };
      setAxisBox((prev) => (prev.widthPx === next.widthPx && prev.fontPx === next.fontPx ? prev : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  }, [riding]);
  const axis = distanceTicks(scale.view, axisBox.widthPx, axisBox.fontPx);

  // 押せる名前のある図は標高の図の1つにし、帯はなぞる操作だけを受ける（読み上げは1つの図が持つ）。
  const chartProps = (decorative: boolean) => ({
    scale,
    label: tp("chart"),
    usage: tp("chartUsage"),
    decorative,
    selected,
    onSelect,
    progressKm,
    riding,
  });
  const wholeXOf = (km: number) => (km / scale.widthKm) * PROFILE_VIEW_WIDTH;
  const gain = elevationGainM === null ? null : tp("ascent", { value: String(Math.round(elevationGainM)) });

  return (
    <div ref={bindContainer} className="flex flex-col gap-1" {...pinchHandlers}>
      {heading && (
        <div className={cn("flex min-h-8 items-center gap-2 px-0.5", textClass)}>
          <span className="text-muted-strong">{tp("chart")}</span>
          {gain !== null && <span className="font-bold whitespace-nowrap tabular-nums">{gain}</span>}
          <span className="font-bold whitespace-nowrap tabular-nums">
            {tp("burdenTotal", { value: formatPenalty(penalty.burden_seconds) })}
          </span>
          {selected !== null && segmentOnMap !== undefined && (
            <span className="ml-auto flex items-center">
              <SectionOnMapButton onMap={segmentOnMap} />
            </span>
          )}
        </div>
      )}
      <BurdenChipRow chips={chips} shown={shown} onToggle={toggle} catalog={catalog} />
      <div className="relative">
        <ProfileChart
          {...chartProps(false)}
          height={ELEVATION_HEIGHT}
          endRole={longest?.endRole ?? null}
          progressMarkY={progressValue === null ? null : yOf(progressValue)}
          valueTicks={valueTicks}
          waypoints={waypointKms.map((km) => ({
            km,
            arrivalAt: arrivalClock === null ? null : new Date(arrivalClock(km)),
          }))}
        >
          {axis.ticks.map(({ km }) => (
            <line
              key={km}
              x1={scale.xOf(km)}
              x2={scale.xOf(km)}
              y1={0}
              y2={PROFILE_VIEW_HEIGHT}
              className="stroke-current text-border"
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {elevationShape(scale.xOf, "chart")}
        </ProfileChart>
        {focusSlope !== undefined && (
          <div
            data-climb-slope
            className={cn(
              "pointer-events-none absolute top-0.5 left-1/2 -translate-x-1/2 rounded-xs bg-surface/90 px-1.5 whitespace-nowrap tabular-nums shadow-sm",
              textClass,
            )}
          >
            {tp("slope", {
              label: costAxisLabel(catalog, CLIMB_AXIS_ID),
              value: formatPenalty(focusSlope.seconds),
              km: (focusSlope.endKm - focusSlope.startKm).toFixed(1),
              gain: focusSlope.gainM === null ? "-" : String(Math.round(focusSlope.gainM)),
            })}
          </div>
        )}
      </div>
      {bands.map((axis) => {
        const color = costAxisColor(catalog, axis.axisId);
        const levelCount = axis.lens.thresholds.length + 1;
        return (
          <div key={axis.axisId} className="flex flex-col gap-0.5" data-burden-band={axis.axisId}>
            <div className={cn("px-0.5 text-muted-strong", textClass)}>{axis.label}</div>
            <ProfileChart {...chartProps(true)} height={BAND_HEIGHT}>
              {scale.columns.map((column) => {
                const shade = levelShade(
                  lensLevel(axis.lens.thresholds, column.segment.lens_seconds_per_km?.[axis.axisId]),
                  levelCount,
                );
                return (
                  shade !== null && (
                    <rect
                      key={column.startKm}
                      x={scale.xOf(column.startKm)}
                      y={0}
                      width={scale.xOf(column.endKm) - scale.xOf(column.startKm)}
                      height={PROFILE_VIEW_HEIGHT}
                      fill={color}
                      opacity={shade}
                    />
                  )
                );
              })}
            </ProfileChart>
          </div>
        );
      })}
      <div
        ref={axisRef}
        aria-hidden="true"
        data-profile-axis
        className={cn(
          "relative mx-1 whitespace-nowrap text-muted-strong tabular-nums",
          riding ? "h-5" : "h-4",
          textClass,
        )}
      >
        <span className="absolute left-0">{axis.start}</span>
        {axis.ticks.map(({ km, label, ratio }) => (
          <span key={km} className="absolute -translate-x-1/2" style={{ left: `${ratio * 100}%` }}>
            {label}
          </span>
        ))}
        <span className="absolute right-0">{axis.end}</span>
      </div>
      {bands.length > 0 && <p className={cn("px-0.5 text-muted", textClass)}>{tp("shadeLegend")}</p>}
      {zoomed && (
        <ProfileOverview widthKm={scale.widthKm} view={scale.view} onView={setView}>
          {elevationShape(wholeXOf, "overview")}
        </ProfileOverview>
      )}
    </div>
  );
}
