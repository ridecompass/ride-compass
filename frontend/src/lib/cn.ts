import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// tailwind-mergeは既定の影の名前（sm・md等）しか影と知らず、`app/globals.css`の`@theme`で足した名前を影の色と取り違えて
// `shadow-none`で消さない。足した名前をここで教える（揃っていることは structure/classNames.test.ts が見る）。
export const THEME_SHADOWS = ["float", "sheet", "edge"];
const twMerge = extendTailwindMerge({ extend: { theme: { shadow: THEME_SHADOWS } } });

// 条件付きのclassNameをまとめ、同じCSSプロパティを指すTailwindのクラスは後ろを勝たせる。
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
