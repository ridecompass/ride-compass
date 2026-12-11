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
  /** 一覧を開くボタン（`ProfilePickerButton`か、押すと一覧も開く切り替えのタブ）。 */
  trigger: ReactElement;
  /** 見出しの下に出す、図の見方の文。 */
  guide?: ReactNode;
  /** 一覧の行（`li`。使い方の文は行が持つ）。 */
  children: ReactNode;
  /** 開いているか（置き場が開く時を決めるとき）。無ければボタンを押すたびに開閉する。 */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/** 道のりのグラフの、図に出すものを選ぶ一覧（「重ねる情報」のタブの重ねる情報と、「負荷の色分け」の積む負荷）。 */
export default function ProfileLayerPicker({
  title,
  trigger,
  guide,
  children,
  open,
  onOpenChange,
}: ProfileLayerPickerProps) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent side="bottom" align="end" scroll className="w-72 px-3 py-2.5 rounded-sm">
        <p className="mb-1 font-bold">{title}</p>
        {guide && <div className="text-hint mb-2 text-muted">{guide}</div>}
        <List textRows aria-label={title} className="text-body">
          {children}
        </List>
      </PopoverContent>
    </Popover>
  );
}

/** 走行中の図の右上の、一覧を開くボタン。今図に出している数を印にする。 */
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
