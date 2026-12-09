"use client";

import { createElement } from "react";
import { useRowDescription } from "@/features/map/LegendCheckboxList/LegendRow";
import type { LensId } from "@/lib/mapDisplay/routeStyleModes";
import { RadioMark, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { axisIconFor } from "@/components/ui/icons/axisIconPalette";
import { typeRole } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";

export interface LensOption {
  id: LensId;
  label: string;
  color: string;
  /** レンズの説明（倍率のタブと同じ費用の軸の一覧の説明文）。(i) で行の下に開く。 */
  description: string;
  /** レンズのアイコン（倍率のタブと同じ）。未設定は汎用のアイコン。 */
  iconId?: string;
}

// 部品は費用の軸のアイコンの固定の辞書から引くので描くたびに作られないが、`const Icon = …; <Icon />`の形は
// react-hooks/static-componentsが描くたびに作る形と読むため、createElementで描く。
function AxisIcon({ iconId }: { iconId?: string }) {
  return createElement(axisIconFor(iconId), { size: 14 });
}

/** 選択肢の1行。チェックの代わりに1つだけ選ぶ印を出し、(i) は説明を行のすぐ下に開く。 */
export function LensRow({ option }: { option: LensOption }) {
  const hint = useRowDescription(option.label, option.description, "この要因の説明を、行のすぐ下に開きます。");
  return (
    <div className={cn(typeRole.body, "flex w-full flex-col")}>
      <div className="flex items-center gap-1">
        <ToggleGroupItem value={option.id} className="min-w-0 flex-1">
          <RadioMark />
          <span
            aria-hidden="true"
            className="inline-flex w-5 flex-shrink-0 justify-center"
            style={{ color: option.color }}
          >
            <AxisIcon iconId={option.iconId} />
          </span>
          <span className="min-w-0">{option.label}</span>
        </ToggleGroupItem>
        {hint.toggle}
      </div>
      {hint.text}
    </div>
  );
}
