"use client";

import type { ReactNode } from "react";

import { List } from "@/components/ui/List/List";
import { Badge } from "@/components/ui/Badge/Badge";
import { Button } from "@/components/ui/Button/Button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { ChooseItemsIcon } from "@/components/ui/icons/lucideIcons";

interface ProfileLayerPickerProps {
  /** 一覧の見出し。ボタンの読み上げの名前も兼ねる。 */
  title: string;
  /** ボタンに出す短い名前（`title`に含まれる言葉）。 */
  label: ReactNode;
  /** ボタンの使い方の文。 */
  usage: string;
  /** 今図に出している数（ボタンの印）。 */
  count: number;
  /** 見出しの下に出す、図の見方の文。 */
  guide?: ReactNode;
  /** 一覧の行（`li`。使い方の文は行が持つ）。 */
  children: ReactNode;
}

/** 道のりのグラフの右上の、図に出すものを選ぶ一覧（「重ねる情報」のタブの重ねる情報と、「負荷の色分け」の積む負荷）。ボタンに今出している数を出す。 */
export default function ProfileLayerPicker({ title, label, usage, count, guide, children }: ProfileLayerPickerProps) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="float" size="sm" className="relative shadow-none" aria-label={title} usage={usage}>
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
      </PopoverTrigger>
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
