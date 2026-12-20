/** 道の線の層（画面の設定の`road_classes.map_layers`）の凡例の行（区分・その他／該当なし・データなし）。地図の線・地図の凡例・
 * 道のりのグラフの帯が同じ行を読む——別々に持つと、同じ道が地図と帯で違う色・呼び名になる。
 * 層・区分・色・呼び名は配られた層が決め、ここは受け取って行に並べるだけ。 */
import { mapDisplay } from "@/types/generated/mapDisplay";
import palette from "@/types/generated/palette.json";
import type { RoadMapLayerView } from "@/types/route";

import { NO_DATA_LEGEND_BAND } from "@/lib/mapDisplay/mapColorLegend";
import { valueMembers } from "@/lib/valueMembers";

/** 凡例の「その他」（どの区分にも入らない道）の鍵。 */
export const ROAD_OTHER_KEY = "other";

export type RoadTrackRow = {
  readonly key: string;
  readonly label: string;
  /** 見せる短い名前（区分の略名。無い行は`label`を見せる）。 */
  readonly shortLabel?: string | null;
  readonly description?: string;
  readonly color: string;
  readonly isFallback?: boolean;
  /** 区分の小見出しの名前（区分の外の行と、小見出しの無い区分は持たない）。 */
  readonly group?: string | null;
  /** 区間の小窓で言わない区分か（言わなくても利用者が前提にしている区分）。区分の外の行は持たない。 */
  readonly assumed?: boolean;
};

function classRow({ short_label, ...rest }: RoadMapLayerView["classes"][number]): RoadTrackRow {
  return { ...rest, shortLabel: short_label };
}

/** 区分に入らない道の行。データなしを分けない層では、区分の外の道は全部「該当しない」ことそのものなので呼び方を変える。 */
function otherRow(layer: RoadMapLayerView): RoadTrackRow {
  const row = layer.has_no_data ? mapDisplay.legendSharedRows.other : mapDisplay.legendSharedRows.notApplicable;
  return { key: ROAD_OTHER_KEY, ...row, color: palette.semantic.no_data };
}

/** どの区分にも入らない行（その他・該当なし・データなし）か。 */
export function isUnclassifiedRow(row: RoadTrackRow): boolean {
  return row.key === ROAD_OTHER_KEY || row.isFallback === true;
}

/** 凡例の行の並び。区分、その他（該当なし）、データなしを分ける層ではデータなし。 */
export function roadTrackRows(layer: RoadMapLayerView): readonly RoadTrackRow[] {
  return [...layer.classes.map(classRow), otherRow(layer), ...(layer.has_no_data ? [NO_DATA_LEGEND_BAND] : [])];
}

/** 層の値`value`（区分の鍵・区分の組・「データなし」）が入る凡例の行の全部。区分の組は組の区分の行を`order`（区分の鍵を強い順に
 * 並べたもの。`lib/roadAvoidance.ts: classKeysByStrength`）の並びで返す。nullと知らない鍵は、区分の外の道の行（その他・該当なし）。 */
export function roadTrackRowsOf(
  layer: RoadMapLayerView,
  value: string | null,
  order: readonly string[],
): readonly RoadTrackRow[] {
  if (value === mapDisplay.road.noDataValue) return [NO_DATA_LEGEND_BAND];
  const members = value === null ? [] : valueMembers(value);
  const rows = order.flatMap((key) =>
    members.includes(key) ? layer.classes.filter((candidate) => candidate.key === key).map(classRow) : [],
  );
  return rows.length === 0 ? [otherRow(layer)] : rows;
}

/** 層の値`value`で描く凡例の行（区分の組なら`order`で一番先の区分の行）。 */
export function roadTrackRowOf(layer: RoadMapLayerView, value: string | null, order: readonly string[]): RoadTrackRow {
  return roadTrackRowsOf(layer, value, order)[0]!;
}
