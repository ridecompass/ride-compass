// 部品が付ける、説明を見る状態のための印。印を付けるのは部品の層で、読むのは説明を見る状態（`components/UsageGuide`）。

/** 説明を見る状態の自分の部品（案内・説明の面）に付ける印。ここを押した操作は止めない。 */
export const USAGE_GUIDE_ATTRIBUTE = "data-usage-guide";

/** 説明を見る状態の自分の部品（案内・説明の面）の中か。 */
export function isInUsageGuide(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(`[${USAGE_GUIDE_ATTRIBUTE}]`) !== null;
}

/** 押すと浮きパネルを開く部品の印（`Popover/Popover.tsx: PopoverTrigger`が付ける）。 */
export const USAGE_OPENS_ATTRIBUTE = "data-usage-opens";
