/** 並びを、続く同じ小見出しの塊へ分ける（並びは変えない）。小見出しの無い行（null・undefined）は小見出しnullの塊になる。 */
export function groupRuns<T>(
  items: readonly T[],
  groupOf: (item: T) => string | null | undefined,
): readonly { readonly group: string | null; readonly items: readonly T[] }[] {
  const runs: { group: string | null; items: T[] }[] = [];
  for (const item of items) {
    const group = groupOf(item) ?? null;
    const last = runs.at(-1);
    if (last !== undefined && last.group === group) last.items.push(item);
    else runs.push({ group, items: [item] });
  }
  return runs;
}
