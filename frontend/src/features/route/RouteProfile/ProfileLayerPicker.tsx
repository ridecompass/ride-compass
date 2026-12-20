"use client";

import type { ComponentProps, ReactElement, ReactNode } from "react";

import { List } from "@/components/ui/List/List";
import { Badge } from "@/components/ui/Badge/Badge";
import { Button } from "@/components/ui/Button/Button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { ChooseItemsIcon } from "@/components/ui/icons/lucideIcons";

interface ProfileLayerPickerProps {
  /** 一覧の見出し。 */
  title: string;
  /** 一覧を開くボタン（`ProfilePickerButton`）。 */
  trigger: ReactElement;
  /** 一覧の行（`li`。使い方の文は行が持つ）。 */
  children: ReactNode;
}

/** 道のりのグラフの、図に出す情報（標高・道の区分の帯）を選ぶ一覧。 */
export default function ProfileLayerPicker({ title, trigger, children }: ProfileLayerPickerProps) {
  return (
    <Popover>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent side="bottom" align="end" scroll className="w-72 px-3 py-2.5 rounded-sm">
        <p className="mb-1 font-bold">{title}</p>
        <List textRows aria-label={title} className="text-body">
          {children}
        </List>
      </PopoverContent>
    </Popover>
  );
}

/** 標高の段の見出しの右の、一覧を開くボタン。今図に出している数を印にする。 */
export function ProfilePickerButton({
  title,
  label,
  usage,
  count,
  ...props
}: { title: string; label: ReactNode; usage: string; count: number } & ComponentProps<"button">) {
  return (
    <Button variant="float" size="sm" className="relative shadow-none" aria-label={title} usage={usage} {...props}>
      <ChooseItemsIcon />
      {label}
      {count > 0 && (
        <>
          {/* 印の幅だけ名前の右を空け、名前が何行でも印を掛けない（ボタンの余白の段は上書きしない）。 */}
          <span aria-hidden="true" className="w-2" />
          <Badge variant="count" aria-hidden="true" className="absolute -top-1 right-0">
            {count}
          </Badge>
        </>
      )}
    </Button>
  );
}
