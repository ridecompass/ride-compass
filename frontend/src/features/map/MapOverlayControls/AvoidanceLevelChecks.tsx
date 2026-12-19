"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { Checkbox } from "@/components/ui/Checkbox/Checkbox";
import type { LevelCheck, LevelCheckState } from "@/features/map/view/avoidanceLevelChecks";
import type { AvoidanceLevel } from "@/lib/roadAvoidance";

/** 押した段の名前を出しておく時間（ミリ秒）。名前は長押しの説明と読み上げにもあるので、押した直後に読める間だけ出す。 */
const PRESSED_NAME_MS = 1500;

interface AvoidanceLevelChecksProps {
  levels: readonly LevelCheck[];
  all: LevelCheckState | null;
  /** 段`level`（null は全部の段）の道を塗るか。 */
  onCheck: (level: AvoidanceLevel | null, on: boolean) => void;
}

/** 避け方の段ごとのチェックを、道路タブの目盛りと同じ並びで1本の線の上に並べ、仕切りの右に全部の段のチェックを置く。チェックは
 * 段の色で、名前は押したときだけ押したチェックの上に短く出す。 */
export default function AvoidanceLevelChecks({ levels, all, onCheck }: AvoidanceLevelChecksProps) {
  const t = useTranslations("map.overlay");
  const allName = t("allLevels");
  const [pressed, setPressed] = useState<string | null>(null);
  useEffect(() => {
    if (pressed === null) return;
    const timer = setTimeout(() => setPressed(null), PRESSED_NAME_MS);
    return () => clearTimeout(timer);
  }, [pressed]);
  const check = (name: string, checked: LevelCheckState | null, on: (next: boolean) => void, color?: string) => (
    <span key={name} className="relative flex">
      <Checkbox
        size="compact"
        checked={checked ?? false}
        disabled={checked === null}
        onCheckedChange={(next) => {
          setPressed(name);
          on(next);
        }}
        aria-label={name}
        usage={name}
        {...(color === undefined ? {} : { color })}
      />
      {pressed === name && (
        <span
          aria-hidden="true"
          className="text-caption pointer-events-none absolute bottom-full left-1/2 z-10 -translate-x-1/2 rounded-sm bg-foreground px-1.5 py-0.5 whitespace-nowrap text-background"
        >
          {name}
        </span>
      )}
    </span>
  );
  return (
    <div role="group" aria-label={t("levelChecks")} className="flex items-center gap-1.5 py-0.5">
      <span className="relative flex before:absolute before:inset-x-3.5 before:top-1/2 before:h-px before:bg-muted">
        {levels.map((level) => check(level.name, level.checked, (on) => onCheck(level.key, on), level.color))}
      </span>
      <span aria-hidden="true" className="h-4.5 w-px bg-border" />
      {check(allName, all, (on) => onCheck(null, on))}
    </div>
  );
}
