import type { ReactNode } from "react";

import { SplitRow } from "@/components/ui/SplitRow/SplitRow";
import { textVariants } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";

/**
 * 詳細設定のまとまり（負荷・道路）の見出しの行。左に名前、右に脇の操作（「標準に戻す」等）を置く。
 */
export default function DetailsGroupHeader({ title, actions }: { title: string; actions: ReactNode }) {
  return <SplitRow start={<h3 className={cn(textVariants({ variant: "label" }), "m-0")}>{title}</h3>} end={actions} />;
}
