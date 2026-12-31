import { legendSwatchBackground, type LegendEntry } from "@/lib/mapDisplay/legendFilter";

/** 凡例の色の段を横に並べた帯。受け皿の行（「データなし」等）は段に数えず、並べる段が無ければ何も描かない。
 * 段の数に依らず固定の幅で等分し、段の多い凡例でも横に伸ばさない。狭いときは隣の名前より先に縮める。 */
export function LegendBand({ entries }: { entries: readonly LegendEntry[] }) {
  const bands = entries.filter((entry) => !entry.isFallback);
  if (bands.length === 0) return null;
  return (
    <span aria-hidden="true" className="flex h-1.5 w-12 min-w-0 shrink-8 overflow-hidden rounded-sm">
      {bands.map((entry) => (
        <span key={entry.key} className="flex-1" style={{ background: legendSwatchBackground(entry) }} />
      ))}
    </span>
  );
}
