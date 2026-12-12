"use client";

import { useTranslations } from "next-intl";
import { useMemo, type ReactNode } from "react";

import { Checkbox } from "@/components/ui/Checkbox/Checkbox";
import { Dot } from "@/components/ui/Dot/Dot";
import ProfileChart from "@/features/route/ProfileChart/ProfileChart";
import { PROFILE_VIEW_HEIGHT, profileTextClass, useProfileScale } from "@/features/route/ProfileChart/profileScale";
import { SectionOnMapButton, type SectionOnMap } from "@/features/route/SegmentDetail/SegmentDetail";
import type { CostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { cn } from "@/lib/cn";
import { costLensColorOf } from "@/lib/mapDisplay/costLensPaint";
import type { LensId } from "@/lib/mapDisplay/routeStyleModes";
import type { MapTheme } from "@/lib/mapTheme";
import { formatPenalty } from "@/lib/routePenalty";
import type { PenaltyBreakdown, RouteSegmentDetail, SelectedRouteSegment } from "@/types/route";

import { bandLegendRows, layerBand, layerLine, layerValueAtKm, type BandLayer, type LineLayer } from "./profileLayers";
import ProfileLayerPicker, { ProfilePickerButton } from "./ProfileLayerPicker";
import { useChosenProfileLayers, type ProfileLayerSelection } from "./useProfileLayers";

/** 段ごとの図の高さ。標高の図は走行中に遠目で読むので、結果の図より高くする。 */
const ELEVATION_HEIGHT = { result: "4rem", riding: "4.5rem" } as const;
const BURDEN_HEIGHT = "0.9rem";
const BAND_HEIGHT = "0.6rem";
/** 標高の線の上下に空ける余白（描画の縦座標）。最高・最低の点が枠に貼り付かないようにする。 */
const LINE_TOP = 12;
const LINE_BOTTOM = PROFILE_VIEW_HEIGHT - 8;
/** 距離の目盛りの刻みの候補（km）。目盛りが5つ以下になる最小の刻みを使う。 */
const TICK_STEPS_KM = [1, 2, 5, 10, 20, 50, 100, 200];
const MAX_TICKS = 5;
/** 右端の終点の距離の札と重ならないよう、刻みの目盛りは横軸のこの割合より左にだけ置く。 */
const TICK_END_RATIO = 0.9;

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
  /** 横軸の右端の距離。 */
  scaleKm: number;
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
}

/** 目盛りが`MAX_TICKS`以下になる最小の刻み。 */
function tickStepKm(widthKm: number): number {
  return TICK_STEPS_KM.find((step) => widthKm / step <= MAX_TICKS) ?? TICK_STEPS_KM[TICK_STEPS_KM.length - 1];
}

/** 道のりのグラフ。同じ横軸の段を、見出しの行とその下の図の組で上から並べる: 標高（線と薄い面）、地図で選んでいる負荷の色分けの帯
 * （地図のルートの線と同じ段の色）、選んだ道の区分の帯、距離の目盛り。選んだ地点の中身は地図の区間の小窓が出す。 */
export default function RouteProfile({
  segments,
  catalog,
  penalty,
  elevationGainM,
  lens: lensId,
  mapTheme,
  scaleKm,
  selected,
  onSelect,
  segmentOnMap,
  progressKm = null,
  waypointKms,
  arrivalClock,
  layers,
  riding = false,
}: RouteProfileProps) {
  const tp = useTranslations("route.profile");
  const tf = useTranslations("route.figures");
  const scale = useProfileScale(segments, scaleKm);
  const { available, chosen } = useChosenProfileLayers(layers.ids);
  const elevationLayer = chosen.find((layer): layer is LineLayer => layer.draw.kind === "line");
  const elevation = useMemo(
    () => (elevationLayer === undefined ? null : layerLine(scale.columns, elevationLayer)),
    [scale, elevationLayer],
  );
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
        ? penalty.total_seconds
        : penalty.axis_seconds[lens.axisId];
  const textClass = profileTextClass(riding);

  const range = elevation?.range ?? null;
  const yOf = (value: number) =>
    range === null || range.max <= range.min
      ? (LINE_TOP + LINE_BOTTOM) / 2
      : LINE_BOTTOM - ((value - range.min) / (range.max - range.min)) * (LINE_BOTTOM - LINE_TOP);
  const unit = elevationLayer?.draw.unit ?? "";
  const valueTicks =
    range === null
      ? []
      : [
          { y: yOf(range.max), label: `${Math.round(range.max)}${unit}` },
          { y: yOf(range.min), label: `${Math.round(range.min)}${unit}` },
        ];
  const progressValue =
    progressKm === null || elevation === null ? null : layerValueAtKm(scale.columns, elevation.runs, progressKm);
  const linePoints = (run: readonly { km: number; value: number }[]) =>
    run.map((point) => `${scale.xOf(point.km)},${yOf(point.value)}`).join(" ");

  const stepKm = tickStepKm(scale.widthKm);
  const tickKms: number[] = [];
  for (let km = stepKm; km < scale.widthKm * TICK_END_RATIO; km += stepKm) tickKms.push(km);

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
                <span>{legend.label}</span>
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
  const fill = (key: string | number, startKm: number, endKm: number, color: string) => (
    <rect
      key={key}
      x={scale.xOf(startKm)}
      y={0}
      width={scale.xOf(endKm) - scale.xOf(startKm)}
      height={PROFILE_VIEW_HEIGHT}
      fill={color}
    />
  );

  return (
    <div className="flex flex-col gap-0.5">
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
          progressMarkY={progressValue === null ? null : yOf(progressValue)}
          valueTicks={valueTicks}
          waypoints={waypointKms.map((km) => ({
            km,
            arrivalAt: arrivalClock === null ? null : new Date(arrivalClock(km)),
          }))}
        >
          {tickKms.map((km) => (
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
          {elevation.runs.map((run, index) => (
            <g key={index}>
              <polygon
                points={`${scale.xOf(run[0].km)},${PROFILE_VIEW_HEIGHT} ${linePoints(run)} ${scale.xOf(run[run.length - 1].km)},${PROFILE_VIEW_HEIGHT}`}
                className="fill-current text-muted-strong"
                opacity={0.2}
              />
              <polyline
                points={linePoints(run)}
                fill="none"
                className="stroke-current text-foreground"
                strokeWidth={1.75}
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          ))}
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
        {colorOf !== null &&
          scale.columns.map((column) =>
            fill(
              column.startKm,
              column.startKm,
              column.endKm,
              colorOf(lens === null ? null : column.segment.lens_seconds_per_km?.[lens.axisId]),
            ),
          )}
      </ProfileChart>
      {bands.map(({ layer, pieces }) => (
        <div key={layer.id} className="flex flex-col gap-0.5" data-layer={layer.id}>
          {heading(layer.label)}
          <ProfileChart {...chartProps(true)} height={BAND_HEIGHT}>
            {pieces.map((piece) => fill(piece.startKm, piece.startKm, piece.endKm, piece.row.color))}
          </ProfileChart>
        </div>
      ))}
      <div aria-hidden="true" className={cn("relative mx-1 text-muted-strong tabular-nums", riding ? "h-5" : "h-4")}>
        <span className={cn("absolute left-0", textClass)}>0</span>
        {tickKms.map((km) => (
          <span
            key={km}
            className={cn("absolute -translate-x-1/2", textClass)}
            style={{ left: `${(km / scale.widthKm) * 100}%` }}
          >
            {km}
          </span>
        ))}
        <span className={cn("absolute right-0", textClass)}>{scale.widthKm.toFixed(1)}km</span>
      </div>
    </div>
  );
}
