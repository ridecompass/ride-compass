import { createElement, type ComponentProps } from "react";

import { cn } from "@/lib/cn";

type ListProps = (
  | (ComponentProps<"ul"> & { ordered?: false })
  | (ComponentProps<"ol"> & {
      /** 順に意味のある並び（地点の順等）は`ol`で描く。 */
      ordered: true;
    })
) & {
  /** 行が文字だけで、押せる所の高さを持たない。線と文字が付かないよう、線の上下を空ける。 */
  textRows?: boolean;
};

/**
 * 同じ種類の行を縦に並べる一覧。行（直接の子の`li`）と行の間にだけ線を引き、最初の行の上・最後の行の下には引かない。
 * 線は行の上の縁なので、行が自分の縁の色（透明の縁等）を持っていても線の色が勝つ。
 */
export function List({ ordered = false, textRows = false, className, ...props }: ListProps) {
  return createElement(ordered ? "ol" : "ul", {
    "data-slot": "list",
    className: cn(
      "flex flex-col [&>li+li]:border-t [&>li+li]:border-t-border",
      textRows && "[&>li]:py-1 [&>li:first-child]:pt-0 [&>li:last-child]:pb-0",
      className,
    ),
    ...props,
  });
}
