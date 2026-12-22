"use client";

import { useTranslations } from "next-intl";
import { useRef, useState } from "react";

import { Button } from "@/components/ui/Button/Button";
import { Toggle } from "@/components/ui/Toggle/Toggle";
import type { CostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { useIsomorphicLayoutEffect } from "@/hooks/useIsomorphicLayoutEffect";
import { cn } from "@/lib/cn";
import { costAxisColor, costAxisLabel, formatPenalty } from "@/lib/routePenalty";

import { splitChipRow, type BurdenChip } from "./burdenProfile";

const CHIP = "text-caption min-h-6 shrink-0 rounded-full border border-border px-2 whitespace-nowrap tabular-nums";
/** 札の間（`gap-1`）。幅を測って振り分けるときにも使う。 */
const CHIP_GAP_PX = 4;

interface BurdenChipRowProps {
  /** 候補全体の軸ごとの秒（大きい順）。 */
  chips: readonly BurdenChip[];
  /** 表しを出している軸。 */
  shown: readonly string[];
  onToggle: (axisId: string) => void;
  catalog: CostAxisCatalog;
}

/** 負荷の札の行。1行に入らない札と1分未満の札は「ほか」に入れ、「ほか」を押すと入れた札を行の下に詰めて並べる。 */
export default function BurdenChipRow({ chips, shown, onToggle, catalog }: BurdenChipRowProps) {
  const tp = useTranslations("route.profile");
  const [otherOpen, setOtherOpen] = useState(false);
  // 札の幅は、見えない写しの行に全部の札を描いて測る（並べた行は振り分けた後の札しか持たない）。
  const rowRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ row: number; chips: number[]; other: number }>({ row: 0, chips: [], other: 0 });
  useIsomorphicLayoutEffect(() => {
    const row = rowRef.current;
    const measure = measureRef.current;
    if (!row || !measure) return;
    const read = () => {
      const widths = [...measure.children].map((child) => (child as HTMLElement).offsetWidth);
      const next = { row: row.clientWidth, chips: widths.slice(0, -1), other: widths.at(-1) ?? 0 };
      setBox((prev) =>
        prev.row === next.row && prev.other === next.other && prev.chips.join() === next.chips.join() ? prev : next,
      );
    };
    read();
    // 写しの行は、軸の名前が届いたとき・字の形が読み込まれたときにも幅が変わる。
    const observer = new ResizeObserver(read);
    observer.observe(row);
    observer.observe(measure);
    return () => observer.disconnect();
  }, [chips]);
  const { row, other } = splitChipRow(chips, box.chips, box.row, box.other, CHIP_GAP_PX);

  const label = ({ axisId, seconds }: BurdenChip) =>
    tp("chip", { label: costAxisLabel(catalog, axisId), value: formatPenalty(seconds) });
  const chip = (item: BurdenChip) => {
    const on = shown.includes(item.axisId);
    return (
      <Toggle
        key={item.axisId}
        variant="plain"
        pressed={on}
        onClick={() => onToggle(item.axisId)}
        usage={tp("chipUsage")}
        className={cn(CHIP, on ? "border-2" : "text-muted-strong")}
        style={on ? { borderColor: costAxisColor(catalog, item.axisId) } : undefined}
      >
        {label(item)}
      </Toggle>
    );
  };
  const otherLabel = tp("other", { count: other.length });

  return (
    <div className="relative flex flex-col gap-1">
      <div ref={rowRef} className="flex items-center gap-1 overflow-hidden">
        {row.map(chip)}
        {other.length > 0 && (
          <Button
            variant="text"
            size="sm"
            usage={tp("otherUsage")}
            aria-expanded={otherOpen}
            onClick={() => setOtherOpen((open) => !open)}
            className={cn(CHIP, "ml-auto")}
          >
            {otherLabel}
          </Button>
        )}
      </div>
      {otherOpen && other.length > 0 && <div className="flex flex-wrap gap-1">{other.map(chip)}</div>}
      <div aria-hidden="true" className="invisible absolute inset-x-0 top-0 h-0 overflow-hidden">
        <div ref={measureRef} className="flex w-max">
          {chips.map((item) => (
            <span key={item.axisId} className={cn(CHIP, "inline-flex items-center border-2")}>
              {label(item)}
            </span>
          ))}
          <span className={cn(CHIP, "inline-flex items-center")}>{tp("other", { count: chips.length })}</span>
        </div>
      </div>
    </div>
  );
}
