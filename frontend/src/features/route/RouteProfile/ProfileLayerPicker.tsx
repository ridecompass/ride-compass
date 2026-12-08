"use client";

import type { ReactNode } from "react";

import { Button } from "@/components/ui/Button/Button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { ChooseItemsIcon } from "@/components/ui/icons/lucideIcons";
import { typeRole } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";

interface ProfileLayerPickerProps {
  /** 一覧の見出し。ボタンの読み上げの名前も兼ねる。 */
  title: string;
  /** ボタンの使い方の文。 */
  usage: string;
  /** 今図に出している数（ボタンの印）。 */
  count: number;
  /** 見出しの下に出す、図の見方の文。 */
  guide?: ReactNode;
  /** 一覧の行（`li`。使い方の文は行が持つ）。 */
  children: ReactNode;
}

/** 道のりのグラフの右上の、図に出すものを選ぶ一覧（「表示」の重ねる情報と、「難所を色で見る」の積む難所）。ボタンに今出している数を出す。 */
export default function ProfileLayerPicker({ title, usage, count, guide, children }: ProfileLayerPickerProps) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="float"
          size="icon"
          shape="pill"
          className="relative shadow-none"
          aria-label={title}
          usage={usage}
        >
          <ChooseItemsIcon size={16} />
          {count > 0 && (
            <span
              aria-hidden="true"
              className={cn(
                typeRole.caption,
                "absolute -top-1 right-0 h-3.5 min-w-3.5 rounded-full bg-[var(--color-accent)] px-0.5 text-center leading-3.5 text-white",
              )}
            >
              {count}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="end"
        className="max-h-[var(--radix-popover-content-available-height)] w-72 overflow-y-auto rounded-sm px-3 py-2.5"
      >
        <p className="mb-1 font-semibold">{title}</p>
        {guide && <div className={cn(typeRole.hint, "mb-2 text-[var(--color-muted)]")}>{guide}</div>}
        <ul aria-label={title} className={cn(typeRole.body, "flex flex-col gap-1")}>
          {children}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
