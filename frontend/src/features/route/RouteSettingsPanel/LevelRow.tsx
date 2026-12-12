"use client";

import type { ReactNode } from "react";

import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { cn } from "@/lib/cn";

/** 目盛りの段。`color`の無い段は長い目盛りで、選ぶと目立たない色の丸になる（標準の段）。`off`の段は目盛りの代わりに「–」の印を出す
 * （数えない段）。 */
export interface ScaleLevel<K extends string> {
  key: K;
  label: string;
  color: string | null;
  off?: boolean;
}

interface LevelRowProps<K extends string> {
  /** 1段目（名前と(i)）。段の全幅を使う。 */
  name: ReactNode;
  "aria-label": string;
  "aria-description"?: string;
  usage: string;
  /** 並びの順に左から置く。 */
  levels: readonly ScaleLevel<K>[];
  value: K;
  onChange: (value: K) => void;
  className?: string;
}

/**
 * 段を選ぶ一覧の1行（道路タブの行と負荷タブの行）。1段目に名前、2段目の左に選んでいる段の名前、右に1本の目盛りを置く。名前は
 * 目盛りと横に並ばないので長くても折れず、目盛りはどの行でも右端に揃う。
 */
export default function LevelRow<K extends string>({
  name,
  levels,
  value,
  onChange,
  className,
  ...props
}: LevelRowProps<K>) {
  const selected = levels.find(({ key }) => key === value);
  return (
    // 上下の余白を分けて書く。`py-1`のままでは、呼び手が渡す`pb-*`と`cn`で入れ替わらずに両方が残る。
    <div className={cn("flex flex-col pt-1 pb-1", className)}>
      <div className="flex min-h-6 min-w-0 items-center gap-1">{name}</div>
      <div className="flex items-center gap-2">
        {/* 塗らない段（標準・数えない）は目立たない色。色の付く段は、段の色に本文の色を混ぜて同じ色合いのまま地の上で読める濃さに
            する（明るい画面では暗く、暗い画面では明るくなる）。割合は、いちばん薄い段の色でも明るい地・暗い地で 4.5:1 以上になる量。 */}
        <span
          className={cn("text-caption", selected?.color ? "font-bold" : "text-muted")}
          style={
            selected?.color
              ? { color: `color-mix(in srgb, ${selected.color} 45%, var(--color-foreground))` }
              : undefined
          }
        >
          {selected?.label}
        </span>
        <ToggleGroup
          variant="scale"
          className="ml-auto"
          {...props}
          value={value}
          onValueChange={(next) => onChange(next as K)}
        >
          {levels.map((option) => (
            <ToggleGroupItem
              key={option.key}
              value={option.key}
              aria-label={option.label}
              // 数えない段は目盛りの外に置く（項目の地で目盛りの線を隠す。線の上の「–」は線と見分けられない）。
              className={cn(option.off && `bg-background`)}
            >
              {option.key === value ? (
                <span
                  aria-hidden="true"
                  className="block size-3.5 border-2 border-background rounded-full"
                  // 塗らない段は目立たない色。
                  style={{ background: option.color ?? "var(--color-muted)" }}
                />
              ) : option.off ? (
                <span aria-hidden="true" className="text-caption leading-none text-muted">
                  –
                </span>
              ) : (
                <span
                  aria-hidden="true"
                  className={cn("block w-px bg-current text-muted", option.color === null ? "h-3.5" : "h-2.5")}
                />
              )}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
    </div>
  );
}
