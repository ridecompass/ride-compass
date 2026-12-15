// 部品が付ける、説明を見る状態のための印。印を付けるのは部品の層で、読むのは説明を見る状態（`components/UsageGuide`）。

/** 説明を見る状態の自分の部品（案内・説明の面）に付ける印。ここを押した操作は止めない。 */
export const USAGE_GUIDE_ATTRIBUTE = "data-usage-guide";

/** 説明を見る状態の最中か（案内を出している間）。 */
export function isUsageGuideShown(): boolean {
  return document.querySelector(`[${USAGE_GUIDE_ATTRIBUTE}]`) !== null;
}

/** 説明を見る状態の自分の部品（案内・説明の面）の中か。 */
export function isInUsageGuide(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(`[${USAGE_GUIDE_ATTRIBUTE}]`) !== null;
}

/** 押すと浮きパネルを開く部品の印（`Popover/Popover.tsx: PopoverTrigger`が付ける）。 */
export const USAGE_OPENS_ATTRIBUTE = "data-usage-opens";

/** 長押し（マウスは重ねる）の名前の吹き出しを出さない部品の印。押して中身を開く(i)が付ける（重ねて出る名前が、中身より先に出る）。 */
export const NO_NAME_TOOLTIP_ATTRIBUTE = "data-usage-no-tooltip";
