// 区間の小窓の「道路」のタブの行（その区間がどんな道か）を、区間の道の区分の並び（応答の`road_classes`）と好む・避けるにした道
// （ルートの区間の`avoidance_stretches`。押した道には無い）から組む。道の名前は応答に無いので、区分の名前で言う。

import { segmentBandShares, type BandLayer, type ProfileLayer } from "@/features/route/RouteProfile/profileLayers";
import { POPUP_ROWS_MAX } from "@/lib/regulationRows";
import type { RoadAvoidanceView, RouteSegmentDetail, SectionFacts } from "@/types/route";

/** 区間の中で、この割合に満たない区分は出さない（通り過ぎるだけの短い道で、区間の様子を言わない）。 */
const MIN_SHARE = 0.1;
/** 1つの層から出す区分の数の上限（道の種類だけでタブが埋まらず、路面・自転車レーン・周りの行が残る）。 */
const MAX_PER_LAYER = 2;

export type SegmentRoadRow = {
  /** 層のidと区分の鍵を`.`でつないだもの（好む・避けるの行の鍵`row_key`と同じ形）。 */
  readonly key: string;
  /** 区分の層のid（道の線の層か、周りの様子の層）。 */
  readonly layer: string;
  readonly label: string;
  /** 見せる短い名前（区分の略名）。無ければ`label`を見せる。 */
  readonly shortLabel?: string | null;
  /** 区分の色（地図の道の線・標高グラフの帯と同じ）。 */
  readonly color: string;
  /** 区間に占める割合。好む・避けるにした道で、区分の並びに出てこないものはnull。 */
  readonly share: number | null;
  /** 周りの様子（公園・水辺）の区分か。道そのものでないので「沿い」を付けて言う。 */
  readonly surroundings: boolean;
  /** 好む・避けるにした道なら、その段の鍵。 */
  readonly level: string | null;
};

const isBandLayer = (layer: ProfileLayer): layer is BandLayer => layer.draw.kind === "band";

/** 上限の数だけ行を残す。好む・避けるにした道の行を先に残し、並びは変えない（地図の両脇の線の理由を、割合の多い道より先に名指す）。 */
const keepAvoidanceFirst = (rows: readonly SegmentRoadRow[], max: number): SegmentRoadRow[] => {
  const kept = new Set([...rows].sort((a, b) => Number(a.level === null) - Number(b.level === null)).slice(0, max));
  return rows.filter((row) => kept.has(row));
};

/** 「道路」のタブの行を、道の層（画面の設定の並び）ごとに割合の多い順、そのあとに周りの様子を。好む・避けるにした道で割合では出ないものは、
 * 同じ層の行の後ろに足す（地図の両脇の線の理由を、道路のタブで名指す）。1つの層は、足した道を含めて上限の行まで、道の行の全体は
 * 小窓の上限の行までで、どちらも好む・避けるにした道の行を先に残す。 */
export function segmentRoadRows(
  segment: Pick<SectionFacts, "road_classes"> & Partial<Pick<RouteSegmentDetail, "avoidance_stretches">>,
  layers: readonly ProfileLayer[],
  avoidanceRows: RoadAvoidanceView["rows"],
  /** 道の線の層のid（画面の設定の`road_classes.map_layers`）。ほかの帯の層は道の周りの様子。 */
  roadLayerIds: readonly string[],
): SegmentRoadRow[] {
  const stretches = segment.avoidance_stretches ?? [];
  const levelOf = new Map(stretches.map((stretch) => [stretch.row_key, stretch.level]));
  const rowsOf = (layer: BandLayer, surroundings: boolean): SegmentRoadRow[] => {
    return segmentBandShares(segment, layer)
      .filter(({ row, share }) => share >= MIN_SHARE && row.assumed !== true)
      .map(({ row, share }) => {
        const key = `${layer.id}.${row.key}`;
        return {
          key,
          layer: layer.id,
          label: row.label,
          shortLabel: row.shortLabel,
          color: row.color,
          share,
          surroundings,
          level: levelOf.get(key) ?? null,
        };
      });
  };
  const bands = layers.filter(isBandLayer);
  const roads = bands.filter((layer) => roadLayerIds.includes(layer.id)).flatMap((layer) => rowsOf(layer, false));
  const unlisted = stretches.flatMap((stretch): SegmentRoadRow[] => {
    if (roads.some((row) => row.key === stretch.row_key)) return [];
    const row = avoidanceRows.find((candidate) => candidate.key === stretch.row_key);
    return [
      {
        key: stretch.row_key,
        layer: row?.section ?? "",
        label: row?.label ?? stretch.row_key,
        shortLabel: row?.short_label,
        color: "",
        share: null,
        surroundings: false,
        level: stretch.level,
      },
    ];
  });
  const surroundings = bands
    .filter((layer) => !roadLayerIds.includes(layer.id))
    .flatMap((layer) => keepAvoidanceFirst(rowsOf(layer, true), MAX_PER_LAYER));
  const layerOrder = (row: SegmentRoadRow) => roadLayerIds.indexOf(row.layer);
  const grouped = [...roads, ...unlisted].sort((a, b) => layerOrder(a) - layerOrder(b));
  const perLayer = [...new Set(grouped.map((row) => row.layer))].flatMap((layer) =>
    keepAvoidanceFirst(
      grouped.filter((row) => row.layer === layer),
      MAX_PER_LAYER,
    ),
  );
  return [...keepAvoidanceFirst(perLayer, POPUP_ROWS_MAX), ...surroundings];
}
