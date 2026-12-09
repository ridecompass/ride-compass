"use client";

import { useTranslations } from "next-intl";

import ProfileChart from "@/features/route/ProfileChart/ProfileChart";
import type { ProfileWaypoint } from "@/features/route/ProfileChart/ProfileMarks";
import { PROFILE_VIEW_HEIGHT, profileTextClass, type ProfileScale } from "@/features/route/ProfileChart/profileScale";
import { cn } from "@/lib/cn";
import type { SelectedRouteSegment } from "@/types/route";

import { layerValueAtKm, type BandLayer, type BandPiece, type LineLayer, type LinePoint } from "./profileLayers";
import { tone } from "@/components/ui/Text/Text";

/** 折れ線の上下に空ける余白（描画の縦座標）。最高・最低の点が枠に貼り付かないようにする。 */
const LINE_MARGIN = 8;
/** 帯1本の高さと、帯どうしの間（描画の縦座標）。帯はグラフの下から積み、折れ線は残りの上の範囲に描く。 */
const BAND_HEIGHT = 8;
const BAND_GAP = 2;

/** 重ねている情報の、描く値（折れ線と帯）。 */
export type ShownLayers = {
  readonly lines: readonly {
    readonly layer: LineLayer;
    readonly runs: readonly (readonly LinePoint[])[];
    readonly range: { readonly min: number; readonly max: number } | null;
  }[];
  readonly bands: readonly { readonly layer: BandLayer; readonly pieces: readonly BandPiece[] }[];
};

interface LayerProfileProps {
  scale: ProfileScale;
  shown: ShownLayers;
  selected: SelectedRouteSegment | null;
  onSelect?: (selection: SelectedRouteSegment) => void;
  progressKm: number | null;
  waypoints: readonly ProfileWaypoint[];
  riding: boolean;
}

/** 道のりのグラフの「表示」の図。選んだ情報の折れ線を上に、道の区分の帯を下から積んで同じ横軸に描き、図の下に情報ごとの要約を出す。 */
export default function LayerProfile({
  scale,
  shown,
  selected,
  onSelect,
  progressKm,
  waypoints,
  riding,
}: LayerProfileProps) {
  const t = useTranslations("route.profile");
  const rowCount = shown.bands.length;
  const lineBottom = PROFILE_VIEW_HEIGHT - rowCount * (BAND_HEIGHT + BAND_GAP);
  const rowTop = (row: number) => lineBottom + BAND_GAP + row * (BAND_HEIGHT + BAND_GAP);

  function yOf(value: number, range: { min: number; max: number }): number {
    const span = range.max - range.min;
    if (span <= 0) return lineBottom / 2;
    return lineBottom - LINE_MARGIN - ((value - range.min) / span) * (lineBottom - 2 * LINE_MARGIN);
  }

  // 現在地の印は、最初の折れ線（標高等）のその地点の値の高さに置く。
  const firstLine = shown.lines.find(({ range }) => range !== null);
  const progressValue =
    progressKm === null || firstLine === undefined ? null : layerValueAtKm(scale.columns, firstLine.runs, progressKm);
  const progressMarkY = progressValue === null || firstLine?.range == null ? null : yOf(progressValue, firstLine.range);
  // 走行中は図を遠目に読むので、最初の折れ線の最高と最低の高さに単位つきの目盛りを出す。
  const valueTicks =
    !riding || firstLine?.range == null
      ? []
      : [
          {
            y: yOf(firstLine.range.max, firstLine.range),
            label: `${firstLine.layer.label} ${Math.round(firstLine.range.max)}${firstLine.layer.draw.unit}`,
          },
          {
            y: yOf(firstLine.range.min, firstLine.range),
            label: `${Math.round(firstLine.range.min)}${firstLine.layer.draw.unit}`,
          },
        ];

  return (
    <ProfileChart
      scale={scale}
      label={t("layerChart")}
      usage={t("layerChartUsage")}
      selected={selected}
      onSelect={onSelect}
      progressKm={progressKm}
      progressMarkY={progressMarkY}
      valueTicks={valueTicks}
      riding={riding}
      waypoints={waypoints}
      // 図の下の要約は、情報ごとに値の1行だけにする（凡例は「グラフに出す情報」の一覧の行に出し、図の場所を取らない）。
      // 帯は値が無いときだけ文で言う（その地点の区分は、区間の小窓のチップが出す）。
      caption={
        <div className={cn(profileTextClass(riding), "tabular-nums", tone.muted)}>
          {shown.lines.length + rowCount === 0 && <p>{t("chooseLayers")}</p>}
          {shown.lines.map(({ layer, range }) => (
            <p key={layer.id}>
              {range === null
                ? t("noValues", { layer: layer.label })
                : t("range", {
                    layer: layer.label,
                    max: String(Math.round(range.max)),
                    min: String(Math.round(range.min)),
                    unit: layer.draw.unit,
                  })}
            </p>
          ))}
          {shown.bands.map(
            ({ layer, pieces }) => pieces.length === 0 && <p key={layer.id}>{t("noValues", { layer: layer.label })}</p>,
          )}
        </div>
      }
    >
      {shown.bands.map(({ layer, pieces }, index) => (
        <g key={layer.id} data-layer={layer.id}>
          {pieces.map((piece) => (
            <rect
              key={piece.startKm}
              x={scale.xOf(piece.startKm)}
              y={rowTop(index)}
              width={scale.xOf(piece.endKm) - scale.xOf(piece.startKm)}
              height={BAND_HEIGHT}
              fill={piece.row.color}
            />
          ))}
        </g>
      ))}
      {shown.lines.flatMap(({ layer, runs, range }) =>
        range === null
          ? []
          : runs.map((run, index) => (
              <polyline
                key={`${layer.id}-${index}`}
                points={run.map((point) => `${scale.xOf(point.km)},${yOf(point.value, range)}`).join(" ")}
                fill="none"
                className={cn("stroke-current", tone.accent)}
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
              />
            )),
      )}
    </ProfileChart>
  );
}
