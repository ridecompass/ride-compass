import type { ReactNode, Ref } from "react";

import { SplitRow } from "@/components/ui/SplitRow/SplitRow";
import { textVariants } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";

/**
 * 詳細設定のまとまり（負荷・道路）の見出しの行。左に名前、右に脇の操作（「標準に戻す」等）を置く。`headingRef`を渡すと、見出しへ
 * フォーカスを移せる（移すとまとまりが見える所へ送られ、読み上げもそこから始まる）。
 */
export default function DetailsGroupHeader({
  title,
  headingRef,
  actions,
}: {
  title: string;
  headingRef?: Ref<HTMLHeadingElement>;
  actions: ReactNode;
}) {
  return (
    <SplitRow
      start={
        <h3
          ref={headingRef}
          tabIndex={headingRef === undefined ? undefined : -1}
          className={cn(textVariants({ variant: "label" }), "m-0")}
        >
          {title}
        </h3>
      }
      end={actions}
    />
  );
}
