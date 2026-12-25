// 区間の場所の事実のレイヤ。各レイヤの描き方と、応答の区間から値を引く所をここで宣言する。
//
// 描き方は2つ。折れ線は区間の形の点ごとの値（標高は点の3つ目。RFC 7946）を点ごとの道のりに沿ってつなぎ、値の無い点で線を切る（道のりのグラフの
// 標高の図）。帯は区間の中の区分の並び（応答の`road_classes`）で、区間の小窓が区分ごとの割合を出す。帯のレイヤと名前・行（色と呼び名）は
// 「地図に表示する情報」と同じ宣言から引く。

import { translate } from "@/i18n/config";
import { LANDCOVER_CLASSES } from "@/lib/mapDisplay/landcoverClasses";
import { NO_DATA_LEGEND_BAND } from "@/lib/mapDisplay/mapColorLegend";
import { isUnclassifiedRow, roadTrackRowOf, type RoadTrackRow } from "@/lib/mapDisplay/roadTracks";
import { classKeysByStrength, type AvoidanceChoice } from "@/lib/roadAvoidance";
import { segmentPointKms, type RouteSegmentShape, type RouteStretch } from "@/lib/routeDistance";
import { mapDisplay } from "@/types/generated/mapDisplay";
import type { RoadMapLayerView, RouteSegmentDetail } from "@/types/route";

type LayerSegment = Pick<RouteSegmentDetail, "road_classes"> & RouteSegmentShape;
type RoadClassValue = RouteSegmentDetail["road_classes"][string][number]["value"];

/** 折れ線の点。値が無ければnull（線を切る）。 */
type LineValue = { readonly km: number; readonly value: number | null };

export type LineLayer = {
  readonly id: string;
  readonly label: string;
  readonly draw: {
    readonly kind: "line";
    readonly unit: string;
    /** 区間の形の点ごとの、ルートの上の距離と値を通る順に。形の無い区間は点を持たない。 */
    readonly points: (column: RouteStretch<LayerSegment>) => readonly LineValue[];
  };
};

export type BandLayer = {
  /** 地図のレイヤのid。区間の`road_classes`の鍵でもある。 */
  readonly id: string;
  readonly label: string;
  readonly draw: {
    readonly kind: "band";
    /** 区分の値が入る行。 */
    readonly rowOf: (value: RoadClassValue) => RoadTrackRow;
  };
};

export type ProfileLayer = LineLayer | BandLayer;

const LANDCOVER_ROWS: readonly RoadTrackRow[] = [
  ...LANDCOVER_CLASSES.map((cls) => ({
    key: cls.percentField,
    label: cls.label,
    description: cls.description,
    color: cls.color,
    assumed: cls.assumed,
  })),
  NO_DATA_LEGEND_BAND,
];

/** 公園・水辺の値は、最も多いクラスの割合の列の名前。 */
function landcoverRowOf(value: RoadClassValue): RoadTrackRow {
  if (value === null) return NO_DATA_LEGEND_BAND;
  const row = LANDCOVER_ROWS.find((candidate) => candidate.key === value);
  if (row === undefined) throw new Error(`土地被覆のクラスに無い値: ${String(value)}`);
  return row;
}

export const ELEVATION_LAYER: LineLayer = {
  id: "elevation",
  label: translate("route.profile.elevation"),
  draw: {
    kind: "line",
    unit: "m",
    points: ({ segment, startKm }) => {
      if (segment.geometry === null) return [];
      const kms = segmentPointKms(segment, startKm);
      return segment.geometry.coordinates.map((point, i) => ({
        km: kms[i],
        value: point.length > 2 ? point[2] : null,
      }));
    },
  },
};

type SegmentSeries = NonNullable<(typeof mapDisplay.layers)[number]["segmentSeries"]>;

/** 区間の区分の並びの値の語彙ごとの、値の入る行。語彙が増えれば型検査が落ちる。 */
const SERIES_BANDS: Record<SegmentSeries, Pick<BandLayer["draw"], "rowOf">> = {
  landcoverClass: { rowOf: landcoverRowOf },
};

// 区間に区分の並びを載せると宣言した層。並びと名前は「地図に表示する情報」のレイヤのまま。
const DECLARED_LAYERS = mapDisplay.layers.flatMap((layer): BandLayer[] =>
  layer.segmentSeries === null
    ? []
    : [
        {
          id: layer.id,
          label: layer.label,
          draw: { kind: "band", ...SERIES_BANDS[layer.segmentSeries] },
        },
      ],
);

/** 区間の小窓が読むレイヤの全部。道の帯は、画面の設定が配る道の線の層（地図のチップと同じ並び）から作り、2つ以上の区分に当たる区間は
 * 今の避け方の段`avoidance`で一番強い区分の行で描く。 */
export function profileLayers(
  roadLayers: readonly RoadMapLayerView[],
  avoidance: AvoidanceChoice,
): readonly ProfileLayer[] {
  return [
    ELEVATION_LAYER,
    ...DECLARED_LAYERS,
    ...roadLayers.map((layer): BandLayer => {
      const order = classKeysByStrength(avoidance, layer);
      return {
        id: layer.id,
        label: layer.label,
        draw: { kind: "band", rowOf: (value) => roadTrackRowOf(layer, value, order) },
      };
    }),
  ];
}

export type LinePoint = { readonly km: number; readonly value: number };

/** 折れ線の切れ目の無い連なりと、値の最低・最高。値の無い点・形の無い区間で線を切る。値が1つも無ければ`range`はnull。 */
export function layerLine(
  columns: readonly RouteStretch<LayerSegment>[],
  layer: LineLayer,
): { runs: LinePoint[][]; range: { min: number; max: number } | null } {
  const runs: LinePoint[][] = [];
  let run: LinePoint[] = [];
  const close = () => {
    if (run.length > 0) runs.push(run);
    run = [];
  };
  for (const column of columns) {
    const points = layer.draw.points(column);
    if (points.length === 0) close();
    for (const { km, value } of points) {
      if (value === null) {
        close();
        continue;
      }
      const last = run.at(-1);
      // 区間の境目の点は前後の区間の両方にある。
      if (last === undefined || last.km !== km || last.value !== value) run.push({ km, value });
    }
  }
  close();
  const values = runs.flat().map((point) => point.value);
  return { runs, range: values.length === 0 ? null : { min: Math.min(...values), max: Math.max(...values) } };
}

/** 距離`km`の地点の値。`runs`は`layerLine`の折れ線。点の間は両端の値を距離で割り振り、ルートの範囲の外は端へ寄せる。
 * 線の切れ目ではnull。走行中は位置が届くたびに呼ぶので、折れ線を組み直さずに受け取る。 */
export function layerValueAtKm(
  columns: readonly RouteStretch<LayerSegment>[],
  runs: readonly (readonly LinePoint[])[],
  km: number,
): number | null {
  if (runs.length === 0) return null;
  const at = Math.min(columns[columns.length - 1].endKm, Math.max(columns[0].startKm, km));
  for (const run of runs) {
    if (at < run[0].km || at > run[run.length - 1].km) continue;
    if (run.length === 1) return run[0].value;
    const i = Math.max(0, run.findIndex((point) => point.km >= at) - 1);
    const from = run[i];
    const to = run[Math.min(i + 1, run.length - 1)];
    return to.km > from.km ? from.value + ((to.value - from.value) * (at - from.km)) / (to.km - from.km) : from.value;
  }
  return null;
}

/** 区間の層の値の付いた長さに占める、区分の行と割合（0〜1）を、割合の多い順に。どの区分にも入らない道（その他・該当なし・データなし）は
 * 行に出さず、分母には数える（一部しか占めない区分を、区間の大半に見せない）。整数の%に丸めて0%になる行は出さない。 */
export function segmentBandShares(
  segment: Pick<LayerSegment, "road_classes">,
  layer: BandLayer,
): { readonly row: RoadTrackRow; readonly share: number }[] {
  const kmByRow = new Map<string, { row: RoadTrackRow; km: number }>();
  let totalKm = 0;
  for (const { distance_km, value } of segment.road_classes[layer.id] ?? []) {
    totalKm += distance_km;
    const row = layer.draw.rowOf(value);
    if (isUnclassifiedRow(row)) continue;
    const counted = kmByRow.get(row.key);
    kmByRow.set(row.key, { row, km: (counted?.km ?? 0) + distance_km });
  }
  if (totalKm <= 0) return [];
  return [...kmByRow.values()]
    .map(({ row, km }) => ({ row, share: km / totalKm }))
    .filter(({ share }) => Math.round(share * 100) >= 1)
    .sort((a, b) => b.share - a.share);
}
