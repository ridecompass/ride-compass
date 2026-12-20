"use client";

import { useTranslations } from "next-intl";
import { useId, useMemo, useRef, useState, type ReactNode } from "react";

import { Checkbox } from "@/components/ui/Checkbox/Checkbox";
import { Dot } from "@/components/ui/Dot/Dot";
import { ShortLabel } from "@/components/ui/ShortLabel/ShortLabel";
import ProfileChart from "@/features/route/ProfileChart/ProfileChart";
import ProfileOverview from "@/features/route/ProfileChart/ProfileOverview";
import { PROFILE_VIEW_HEIGHT, PROFILE_VIEW_WIDTH, profileTextClass } from "@/features/route/ProfileChart/profileScale";
import { useProfileZoom } from "@/features/route/ProfileChart/useProfileZoom";
import { SectionOnMapButton, type SectionOnMap } from "@/features/route/SegmentDetail/SegmentDetail";
import type { CostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { useIsomorphicLayoutEffect } from "@/hooks/useIsomorphicLayoutEffect";
import { cn } from "@/lib/cn";
import { costLensColorOf } from "@/lib/mapDisplay/costLensPaint";
import type { LensId } from "@/lib/mapDisplay/routeStyleModes";
import type { MapTheme } from "@/lib/mapTheme";
import { routeStretches } from "@/lib/routeDistance";
import { formatPenalty } from "@/lib/routePenalty";
import type { PenaltyBreakdown, PinRole, RouteSegmentDetail, SelectedRouteSegment } from "@/types/route";

import { distanceTicks } from "./distanceTicks";
import { bandLegendRows, layerBand, layerLine, layerValueAtKm, type BandLayer, type LineLayer } from "./profileLayers";
import ProfileLayerPicker, { ProfilePickerButton } from "./ProfileLayerPicker";
import { useChosenProfileLayers, type ProfileLayerSelection } from "./useProfileLayers";

/** 段ごとの図の高さ。結果の標高の図は2本指で広げる指を置けるよう高くし、走行中の図は地図を広く残すよう低くする。 */
const ELEVATION_HEIGHT = { result: "7rem", riding: "4.5rem" } as const;
const BURDEN_HEIGHT = "0.9rem";
const BAND_HEIGHT = "0.6rem";
/** 標高の線の上下に空ける余白（描画の縦座標）。最高・最低の点が枠に貼り付かないようにする。 */
const LINE_TOP = 12;
const LINE_BOTTOM = PROFILE_VIEW_HEIGHT - 8;

interface RouteProfileProps {
  segments: readonly RouteSegmentDetail[];
  /** 負荷の帯を塗るレンズ（総合と費用の軸ごと）。 */
  catalog: CostAxisCatalog;
  /** ルート全体の代償の内訳（RouteCandidate.penalty）。負荷の段の見出しに出す。 */
  penalty: PenaltyBreakdown;
  /** ルートの登りの合計（m）。無ければnull。 */
  elevationGainM: number | null;
  /** 地図で選んでいる負荷の色分け。選んでいなければ総合で塗る。 */
  lens: LensId;
  /** 地図の地の明るさ。負荷の帯を地図のルートの線と同じ色の組で塗る。 */
  mapTheme: MapTheme;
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
  /** グラフに出す情報の選択（結果と走行中の図で1つを共有する）。 */
  layers: ProfileLayerSelection;
  /** 走行中の地図の下の図。文字と標高の図を大きくする。 */
  riding?: boolean;
  /** 横軸の右端を決める候補の区間と、このルートの終わりの地図のピンの役。無ければ横軸はこのルートの長さ。このルートがその候補より
   * 短いとき、終わりにピンと縦の線を置き、その先にその候補の標高を点線で描いて、空きが別の候補の長さの分だと分かるようにする。 */
  longest?: { segments: readonly RouteSegmentDetail[]; endRole: PinRole } | null;
}

/** 道のりのグラフ。同じ横軸の段を、見出しの行とその下の図の組で上から並べる: 標高（線と薄い面）、地図で選んでいる負荷の色分けの帯
 * （地図のルートの線と同じ段の色）、選んだ道の区分の帯、距離の目盛り。選んだ地点の中身は地図の区間の小窓が出す。横軸を広げている間は、
 * 目盛りの下に全体の帯を出す（広げ方は`features/route/ProfileChart/useProfileZoom.ts: useProfileZoom`）。 */
export default function RouteProfile({
  segments,
  catalog,
  penalty,
  elevationGainM,
  lens: lensId,
  mapTheme,
  selected,
  onSelect,
  segmentOnMap,
  progressKm = null,
  waypointKms,
  arrivalClock,
  layers,
  riding = false,
  longest = null,
}: RouteProfileProps) {
  const tp = useTranslations("route.profile");
  const tf = useTranslations("route.figures");
  // 横軸の右端は、選んだルートの長さと同じ求め方（区間の点ごとの道のり）で取り、一番長い候補を選んだときに終わりの印を出さない。
  const longestSegments = longest?.segments ?? null;
  const longestColumns = useMemo(
    () => (longestSegments === null ? [] : routeStretches(longestSegments)),
    [longestSegments],
  );
  const { scale, zoomed, setView, bindContainer, pinchHandlers } = useProfileZoom(
    segments,
    longestColumns.at(-1)?.endKm ?? 0,
    selected,
  );
  const { available, chosen } = useChosenProfileLayers(layers);
  const elevationLayer = chosen.find((layer): layer is LineLayer => layer.draw.kind === "line");
  const elevation = useMemo(
    () => (elevationLayer === undefined ? null : layerLine(scale.columns, elevationLayer)),
    [scale, elevationLayer],
  );
  // 一番長い候補の標高のうち、このルートの終わりより先にかかる区間の分と、終わりより先の値の幅。このルートに標高が無ければ、
  // 縦の幅が決まらず点線が平らに見えるので描かない。
  const beyondElevation = useMemo(() => {
    if (elevationLayer === undefined || elevation?.range == null || scale.routeKm >= scale.widthKm) return null;
    const { runs } = layerLine(
      longestColumns.filter((column) => column.endKm > scale.routeKm),
      elevationLayer,
    );
    const values = runs
      .flat()
      .filter((point) => point.km >= scale.routeKm)
      .map((point) => point.value);
    return { runs, range: values.length === 0 ? null : { min: Math.min(...values), max: Math.max(...values) } };
  }, [elevation, elevationLayer, longestColumns, scale.routeKm, scale.widthKm]);
  const beyondClipId = `beyond${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const bands = useMemo(
    () =>
      chosen
        .filter((layer): layer is BandLayer => layer.draw.kind === "band")
        .map((layer) => ({ layer, pieces: layerBand(scale.columns, layer) })),
    [chosen, scale],
  );
  const lens =
    catalog.lenses === null ? null : (catalog.axes.find((axis) => axis.axisId === lensId) ?? catalog.lenses.totalLens);
  const colorOf = useMemo(() => (lens === null ? null : costLensColorOf(lens, mapTheme)), [lens, mapTheme]);
  const lensSeconds =
    lens === null
      ? undefined
      : lens === catalog.lenses?.totalLens
        ? penalty.burden_seconds
        : penalty.axis_seconds[lens.axisId];
  const textClass = profileTextClass(riding);

  // 縦の幅は点線で描く先の標高も入るように取り、値の目盛りはこのルートの最高・最低に置く。
  const ownRange = elevation?.range ?? null;
  const beyondRange = beyondElevation?.range ?? null;
  const range =
    ownRange === null || beyondRange === null
      ? ownRange
      : { min: Math.min(ownRange.min, beyondRange.min), max: Math.max(ownRange.max, beyondRange.max) };
  const yOf = (value: number) =>
    range === null || range.max <= range.min
      ? (LINE_TOP + LINE_BOTTOM) / 2
      : LINE_BOTTOM - ((value - range.min) / (range.max - range.min)) * (LINE_BOTTOM - LINE_TOP);
  const unit = elevationLayer?.draw.unit ?? "";
  const valueTicks =
    ownRange === null
      ? []
      : [
          { y: yOf(ownRange.max), label: `${Math.round(ownRange.max)}${unit}` },
          { y: yOf(ownRange.min), label: `${Math.round(ownRange.min)}${unit}` },
        ];
  const progressValue =
    progressKm === null || elevation === null ? null : layerValueAtKm(scale.columns, elevation.runs, progressKm);
  /** 標高の線と薄い面（`xOf`の横座標で描く）。 */
  const elevationShape = (xOf: (km: number) => number) =>
    elevation?.runs.map((run, index) => {
      const points = run.map((point) => `${xOf(point.km)},${yOf(point.value)}`).join(" ");
      return (
        <g key={index}>
          <polygon
            points={`${xOf(run[0].km)},${PROFILE_VIEW_HEIGHT} ${points} ${xOf(run[run.length - 1].km)},${PROFILE_VIEW_HEIGHT}`}
            className="fill-current text-muted-strong"
            opacity={0.2}
          />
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

  const layerRows = available.map((layer) => {
    const band = bands.find((shown) => shown.layer.id === layer.id);
    return (
      <li key={layer.id} data-usage={tp("layerRowUsage")}>
        <label className="flex cursor-pointer items-center gap-1.5">
          <Checkbox
            checked={layers.ids.includes(layer.id)}
            onCheckedChange={() => layers.toggle(layer.id)}
            aria-label={layer.label}
          />
          {layer.label}
        </label>
        {band !== undefined && band.pieces.length > 0 && (
          <ul
            aria-label={tp("legend", { layer: layer.label })}
            className="text-caption ml-6 flex flex-wrap gap-x-2 text-muted"
          >
            {bandLegendRows(band.layer, band.pieces).map((legend) => (
              <li key={legend.key} className="flex items-center gap-1">
                <Dot tone="none" style={{ backgroundColor: legend.color }} />
                <ShortLabel label={legend.label} short={legend.shortLabel} />
              </li>
            ))}
          </ul>
        )}
      </li>
    );
  });

  const heading = (name: string, summary?: ReactNode, end?: ReactNode) => (
    <div className={cn("flex items-center gap-2 px-0.5", end !== undefined && "min-h-8", textClass)}>
      <span className="text-muted-strong">{name}</span>
      {summary !== undefined && <span className="font-bold whitespace-nowrap tabular-nums">{summary}</span>}
      {end !== undefined && <span className="ml-auto flex items-center gap-1">{end}</span>}
    </div>
  );
  // 押せる名前のある図は一番上の段の1つにし、下の段はなぞる操作だけを受ける（読み上げは1つの図が持つ）。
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
  const fill = (xOf: (km: number) => number, key: string | number, startKm: number, endKm: number, color: string) => (
    <rect
      key={key}
      x={xOf(startKm)}
      y={0}
      width={xOf(endKm) - xOf(startKm)}
      height={PROFILE_VIEW_HEIGHT}
      fill={color}
    />
  );
  /** 負荷の色分けの帯（`xOf`の横座標で描く）。 */
  const burdenShape = (xOf: (km: number) => number) =>
    colorOf !== null &&
    scale.columns.map((column) =>
      fill(
        xOf,
        column.startKm,
        column.startKm,
        column.endKm,
        colorOf(lens === null ? null : column.segment.lens_seconds_per_km?.[lens.axisId]),
      ),
    );
  const wholeXOf = (km: number) => (km / scale.widthKm) * PROFILE_VIEW_WIDTH;

  return (
    <div ref={bindContainer} className="flex flex-col gap-0.5" {...pinchHandlers}>
      {heading(
        tp("elevation"),
        elevationGainM === null ? undefined : tp("ascent", { value: String(Math.round(elevationGainM)) }),
        <>
          {selected !== null && segmentOnMap !== undefined && <SectionOnMapButton onMap={segmentOnMap} />}
          <ProfileLayerPicker
            title={tp("layerPicker")}
            trigger={
              <ProfilePickerButton
                title={tp("layerPicker")}
                label={tp("layerPickerLabel")}
                usage={tp("layerPickerUsage")}
                count={(elevationLayer === undefined ? 0 : 1) + bands.length}
              />
            }
          >
            {layerRows}
          </ProfileLayerPicker>
        </>,
      )}
      {elevation !== null && (
        <ProfileChart
          {...chartProps(false)}
          height={riding ? ELEVATION_HEIGHT.riding : ELEVATION_HEIGHT.result}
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
          {elevationShape(scale.xOf)}
          {beyondElevation !== null && (
            <g clipPath={`url(#${beyondClipId})`}>
              <defs>
                <clipPath id={beyondClipId}>
                  <rect
                    x={scale.xOf(scale.routeKm)}
                    y={0}
                    width={Math.max(0, PROFILE_VIEW_WIDTH - scale.xOf(scale.routeKm))}
                    height={PROFILE_VIEW_HEIGHT}
                  />
                </clipPath>
              </defs>
              {beyondElevation.runs.map((run, index) => (
                <polyline
                  key={index}
                  points={run.map((point) => `${scale.xOf(point.km)},${yOf(point.value)}`).join(" ")}
                  fill="none"
                  className="stroke-current text-muted"
                  strokeWidth={1.25}
                  strokeDasharray="4 3"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
            </g>
          )}
        </ProfileChart>
      )}
      {heading(
        tf("burden"),
        lens === null ? undefined : (
          <>
            <span className="font-normal">{lens.label}</span>{" "}
            {lensSeconds === undefined ? "" : formatPenalty(lensSeconds)}
          </>
        ),
      )}
      <ProfileChart {...chartProps(elevation !== null)} height={BURDEN_HEIGHT}>
        {burdenShape(scale.xOf)}
      </ProfileChart>
      {bands.map(({ layer, pieces }) => (
        <div key={layer.id} className="flex flex-col gap-0.5" data-layer={layer.id}>
          {heading(layer.label)}
          <ProfileChart {...chartProps(true)} height={BAND_HEIGHT}>
            {pieces.map((piece) => fill(scale.xOf, piece.startKm, piece.startKm, piece.endKm, piece.row.color))}
          </ProfileChart>
        </div>
      ))}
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
          {elevation === null ? burdenShape(wholeXOf) : elevationShape(wholeXOf)}
        </ProfileOverview>
      )}
    </div>
  );
}
