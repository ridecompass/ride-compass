"use client";

import { useTranslations } from "next-intl";
import { useMemo, useRef, useState } from "react";

import ProfileChart, { ProfileBand, ProfileLine, useSvgId } from "@/features/route/ProfileChart/ProfileChart";
import ProfileOverview from "@/features/route/ProfileChart/ProfileOverview";
import {
  areaUnder,
  ELEVATION_HEIGHT,
  heightScale,
  PROFILE_VIEW_HEIGHT,
  PROFILE_VIEW_WIDTH,
  profileTextClass,
  selectedPoint,
} from "@/features/route/ProfileChart/profileScale";
import { SpotMarks, type SpotChoice } from "@/features/route/ProfileChart/SpotMarks";
import { useProfileZoom } from "@/features/route/ProfileChart/useProfileZoom";
import type { CostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { useIsomorphicLayoutEffect } from "@/hooks/useIsomorphicLayoutEffect";
import { cn } from "@/lib/cn";
import { DISTANCE_SHOWN, formatKm, roundToDigits } from "@/lib/numberFormat";
import { costAxisColor, costAxisLabel, formatBurden } from "@/lib/routePenalty";
import { vocabulary } from "@/types/generated/vocabulary";
import type { PenaltyBreakdown, PinRole, RouteCandidate, SelectedRouteSegment } from "@/types/route";

import BurdenChipRow from "./BurdenChipRow";
import { burdenChips, climbSlopes, lensLevel, levelShade } from "./burdenProfile";
import { distanceTicks } from "./distanceTicks";
import { elevationLine, layerValueAtKm } from "./profileLayers";
import { RoadKindBar, Swatch } from "./RoadKindBar";

const BAND_HEIGHT = "0.6rem";
/** 標高の線の上下に空ける余白（描画の縦座標）。最高・最低の点が枠に貼り付かないようにする。 */
const LINE_TOP = 12;
const LINE_BOTTOM = PROFILE_VIEW_HEIGHT - 8;
const CLIMB_AXIS_ID = vocabulary.climbAxisId;
/** 短い範囲の帯も見えるように取る最小の幅（描画の横座標）。 */
const MIN_STRETCH_WIDTH = 4;

const lengthKm = (stretches: readonly (readonly [number, number])[]) =>
  stretches.reduce((km, [from, to]) => km + to - from, 0);

interface RouteProfileProps {
  route: Pick<
    RouteCandidate,
    "segments" | "penalty" | "waypoint_distances_km" | "road_kinds" | "ride_bands" | "avoided_stretches_km"
  >;
  /** 費用の軸の名前・色・レンズの段。 */
  catalog: CostAxisCatalog;
  selected: SelectedRouteSegment | null;
  /** なぞる・押して離すと、その地点の区間を選ぶ。無ければ見るだけの図にする。 */
  onSelect?: (selection: SelectedRouteSegment | null) => void;
  /** 走行中の現在地のルートの上の距離。 */
  progressKm?: number | null;
  /** ルートの上の距離を通る見込みの時刻（ms）を返す関数。あれば経由地の印に着く時刻を添える。 */
  arrivalClock: ((km: number) => number) | null;
  /** 走行中の地図の下の図。文字と標高の図を大きくする。 */
  riding?: boolean;
  /** 横軸の右端の距離（区間の点ごとの道のりで測った、一番長い候補の長さ）と、このルートの終わりの地図のピンの役。無ければ横軸は
   * このルートの長さ。このルートがそれより短いとき、終わりにピンと縦の線を置き、その先の地を切って、空きをデータの欠けに見せない。 */
  longest?: { km: number; endRole: PinRole } | null;
  /** 標高の線の上に印で出す難所。無ければ出さない。 */
  spots?: SpotChoice;
}

/** 標高と負荷のグラフ。上から、道の内訳、負荷の札の行、標高の図（登坂を出しているときは坂を登坂の軸の色で塗る）、登坂以外の出している軸ごとの
 * 濃淡の帯、避けたい道となるべく通る道の帯、距離の目盛りを同じ横軸で並べる。選んだ地点の中身は地図の区間の小窓が出す。横軸を広げている間は、目盛りの下に全体の帯を
 * 出す（広げ方は`features/route/ProfileChart/useProfileZoom.ts: useProfileZoom`）。 */
export default function RouteProfile({
  route,
  catalog,
  selected,
  onSelect,
  progressKm = null,
  arrivalClock,
  riding = false,
  longest = null,
  spots,
}: RouteProfileProps) {
  const tp = useTranslations("route.profile");
  const { segments, penalty } = route;
  const { scale, zoomed, setView, bindContainer, pinchHandlers } = useProfileZoom(segments, longest?.km ?? 0, selected);
  const elevation = useMemo(() => elevationLine(scale.columns), [scale]);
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
    () => (shown.includes(CLIMB_AXIS_ID) ? climbSlopes(scale.columns, CLIMB_AXIS_ID) : []),
    [shown, scale],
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
  const yOf = heightScale(range, LINE_TOP, LINE_BOTTOM);
  const valueTicks =
    range === null
      ? []
      : [
          { y: yOf(range.max), label: `${Math.round(range.max)}m` },
          { y: yOf(range.min), label: `${Math.round(range.min)}m` },
        ];
  const spotY = (ratio: number) => {
    const { startKm, endKm } = scale.view;
    const value = layerValueAtKm(scale.columns, elevation.runs, startKm + ratio * (endKm - startKm));
    return value === null ? PROFILE_VIEW_HEIGHT / 2 : yOf(value);
  };
  const progressValue = progressKm === null ? null : layerValueAtKm(scale.columns, elevation.runs, progressKm);
  const climbColor = costAxisColor(catalog, CLIMB_AXIS_ID);
  /** 標高の線と面と、面のうち坂の範囲を登坂の色で塗ったもの（`xOf`の横座標で描く。`key`は切り抜きの名前を図ごとに分ける）。 */
  const elevationShape = (xOf: (km: number) => number, key: string) =>
    elevation.runs.map((run, index) => {
      const points = run.map((point) => `${xOf(point.km)},${yOf(point.value)}`);
      const area = areaUnder(points, PROFILE_VIEW_HEIGHT);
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
                {slopes.map(({ startKm, endKm }) => (
                  <ProfileBand key={startKm} from={xOf(startKm)} to={xOf(endKm)} fill={climbColor} opacity={0.75} />
                ))}
              </g>
            </>
          )}
          <polyline
            points={points.join(" ")}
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
  // 表示の桁で0kmになる長さの避けたい道は、無いものとして扱う。
  const avoidedKm = roundToDigits(lengthKm(route.avoided_stretches_km), DISTANCE_SHOWN.digits);
  const marked = [
    ...(route.ride_bands.length > 0
      ? [
          {
            key: "preferred",
            color: "var(--color-road-preferred)",
            swatch: "bg-road-preferred",
            label: tp("preferredRoad", {
              ridden: formatKm(route.ride_bands.reduce((km, band) => km + band.ridden_km, 0)),
              whole: formatKm(route.ride_bands.reduce((km, band) => km + band.length_km, 0)),
            }),
            stretches: route.ride_bands.flatMap((band) => band.stretches_km),
          },
        ]
      : []),
    ...(avoidedKm > 0
      ? [
          {
            key: "avoided",
            color: "var(--color-road-avoided)",
            swatch: "bg-road-avoided",
            label: tp("avoidedRoad", { km: formatKm(avoidedKm) }),
            stretches: route.avoided_stretches_km,
          },
        ]
      : []),
  ];
  const wholeXOf = (km: number) => (km / scale.widthKm) * PROFILE_VIEW_WIDTH;

  return (
    <div ref={bindContainer} className="flex flex-col gap-1" {...pinchHandlers}>
      <RoadKindBar kinds={route.road_kinds} />
      <BurdenChipRow chips={chips} shown={shown} onToggle={toggle} catalog={catalog} />
      <div className="relative">
        <ProfileChart
          {...chartProps(false)}
          height={ELEVATION_HEIGHT}
          endRole={longest?.endRole ?? null}
          progressMarkY={progressValue === null ? null : yOf(progressValue)}
          valueTicks={valueTicks}
          waypoints={route.waypoint_distances_km.map((km) => ({
            km,
            arrivalAt: arrivalClock === null ? null : new Date(arrivalClock(km)),
          }))}
        >
          {axis.ticks.map(({ km }) => (
            <ProfileLine key={km} x={scale.xOf(km)} className="stroke-current text-border" strokeWidth={1} />
          ))}
          {elevationShape(scale.xOf, "chart")}
        </ProfileChart>
        {spots && <SpotMarks {...spots} ratioOf={(km) => scale.xOf(km) / PROFILE_VIEW_WIDTH} yAt={spotY} />}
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
              value: formatBurden(focusSlope.seconds),
              km: formatKm(focusSlope.endKm - focusSlope.startKm),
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
                  lensLevel(axis.lens.thresholds, column.segment.lens_seconds_per_km[axis.axisId]),
                  levelCount,
                );
                return (
                  shade !== null && (
                    <ProfileBand
                      key={column.startKm}
                      from={scale.xOf(column.startKm)}
                      to={scale.xOf(column.endKm)}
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
      {marked.length > 0 && (
        <div className="flex flex-col gap-0.5" data-marked-roads>
          <div className={cn("flex flex-wrap gap-x-4 px-0.5 whitespace-nowrap text-muted-strong", textClass)}>
            {marked.toReversed().map(({ key, swatch, label }) => (
              <span key={key}>
                <Swatch className={swatch} />
                {label}
              </span>
            ))}
          </div>
          <ProfileChart {...chartProps(true)} height={BAND_HEIGHT}>
            {marked.flatMap(({ key, color, stretches }) =>
              stretches.map(([from, to], index) => (
                <ProfileBand
                  key={`${key}-${index}`}
                  from={scale.xOf(from)}
                  to={Math.max(scale.xOf(from) + MIN_STRETCH_WIDTH, scale.xOf(to))}
                  fill={color}
                />
              )),
            )}
          </ProfileChart>
        </div>
      )}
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
      {zoomed && (
        <ProfileOverview widthKm={scale.widthKm} view={scale.view} onView={setView}>
          {elevationShape(wholeXOf, "overview")}
        </ProfileOverview>
      )}
    </div>
  );
}
