import type { SectionFacts } from "@/types/route";

/** 小窓のタブ1つに並べる行の上限。超える分は上限の1つ手前までを並べ、残りの数を添える。 */
export const POPUP_ROWS_MAX = 4;

type Regulation = SectionFacts["regulations"][number];

/** 規制のタブの1行: 規制と、地図の番号の印に付ける番号（地図で指す所の無い規制はnull）。 */
export interface RegulationRow {
  readonly row: Regulation;
  readonly number: number | null;
}

/**
 * 規制を、地図で指す所の無いもの（道を通る間に向きを問わず効くもの）を先に、指す所のあるもの（一方通行・交差点で効くもの）を後に
 * 番号を付けて並べ、上限を超えれば上限の1つ手前までにする。規制のタブの行と地図の番号の印は、どちらもこの並びと番号を読む。
 */
export function regulationRows(regulations: readonly Regulation[]): readonly RegulationRow[] {
  const placed = regulations.filter((row) => row.latitude !== null);
  const ordered = [
    ...regulations.filter((row) => row.latitude === null).map((row) => ({ row, number: null })),
    ...placed.map((row, index) => ({ row, number: index + 1 })),
  ];
  return ordered.length > POPUP_ROWS_MAX ? ordered.slice(0, POPUP_ROWS_MAX - 1) : ordered;
}
