import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// tailwind-mergeは既定の影・文字の大きさの名前（sm・md等）しか知らず、`app/globals.css`の`@theme`で足した名前を色と取り違えて
// 後勝ちを解かない（`shadow-none`で消さない・文字の色と大きさの片方を消す）。足した名前をここで教える（揃っていることは
// structure/classNames.test.ts が見る）。
export const THEME_SHADOWS = ["float", "sheet", "edge", "window"];
export const THEME_TEXT = ["caption", "hint", "body", "heading", "input", "title", "glance-sm", "glance", "glance-lg"];
const twMerge = extendTailwindMerge({ extend: { theme: { shadow: THEME_SHADOWS, text: THEME_TEXT } } });

// 条件付きのclassNameをまとめ、同じCSSプロパティを指すTailwindのクラスは後ろを勝たせる。
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
