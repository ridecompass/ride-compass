import { useSyncExternalStore } from "react";
import { createLiveValue } from "@/lib/liveValue";

// 部品が付ける、説明を見る状態のための印と、説明を見る状態を出している間か。印を付け・間かを読むのは部品の層で、印を読み・間を知らせるのは
// 説明を見る状態（`components/UsageGuide`）。

/** 説明を見る状態の自分の部品（案内・説明の面）に付ける印。ここを押した操作は止めない。 */
export const USAGE_GUIDE_ATTRIBUTE = "data-usage-guide";

/** 説明を見る状態の自分の部品（案内・説明の面）の中か。 */
export function isInUsageGuide(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(`[${USAGE_GUIDE_ATTRIBUTE}]`) !== null;
}

/** 出している説明を見る状態の数。 */
const shownGuides = createLiveValue(0);

/** 説明を見る状態を出したと知らせる。返した関数で、出すのをやめたと知らせる。 */
export function showUsageGuide(): () => void {
  shownGuides.set(shownGuides.current() + 1);
  return () => shownGuides.set(shownGuides.current() - 1);
}

/** 説明を見る状態を出している間か。 */
export function useUsageGuideShown(): boolean {
  return useSyncExternalStore(
    shownGuides.subscribe,
    () => shownGuides.current() > 0,
    () => false,
  );
}

/** 押すと浮きパネルを開く部品の印（`Popover/Popover.tsx: PopoverTrigger`が付ける）。 */
export const USAGE_OPENS_ATTRIBUTE = "data-usage-opens";

/** 長押し（マウスは重ねる）の名前の吹き出しを出さない部品の印。押して中身を開く(i)（`components/ui/Button/Button.tsx: Button`の`info`）が付ける（重ねて出る名前が、中身より先に出る）。 */
export const NO_NAME_TOOLTIP_ATTRIBUTE = "data-usage-no-tooltip";
