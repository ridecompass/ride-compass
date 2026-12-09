"use client";

import type { ReactNode } from "react";

import { Badge } from "@/components/ui/Badge/Badge";
import { Button } from "@/components/ui/Button/Button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { ChooseItemsIcon } from "@/components/ui/icons/lucideIcons";
import { tone, typeRole, weight } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";
import { elevation, shape } from "@/components/ui/surface";

interface ProfileLayerPickerProps {
  /** 一覧の見出し。ボタンの読み上げの名前も兼ねる。 */
  title: string;
  /** ボタンに出す短い名前（`title`に含まれる言葉）。 */
  label: string;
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
export default function ProfileLayerPicker({ title, label, usage, count, guide, children }: ProfileLayerPickerProps) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="float"
          shape="pill"
          className={cn("relative", elevation.none)}
          aria-label={title}
          usage={usage}
        >
          <ChooseItemsIcon />
          {label}
          {count > 0 && (
            <Badge variant="count" aria-hidden="true" className="absolute -top-1 right-0">
              {count}
            </Badge>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="end"
        className={cn(
          "max-h-[var(--radix-popover-content-available-height)] w-72 overflow-y-auto px-3 py-2.5",
          shape.box,
        )}
      >
        <p className={cn("mb-1", weight.strong)}>{title}</p>
        {guide && <div className={cn(typeRole.hint, "mb-2", tone.muted)}>{guide}</div>}
        <ul aria-label={title} className={cn(typeRole.body, "flex flex-col gap-1")}>
          {children}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
