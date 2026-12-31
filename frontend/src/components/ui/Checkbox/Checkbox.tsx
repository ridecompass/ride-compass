import * as RadixCheckbox from "@radix-ui/react-checkbox";
import type { Ref } from "react";

import { cn } from "@/lib/cn";

export interface CheckboxProps {
  /** `indeterminate`は一部だけ入っている（まとめて切り替えるチェック）。押すと入る。 */
  checked: boolean | "indeterminate";
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  "aria-label"?: string;
  /** 押せる四方の大きさ。凡例の行（一段奥の行）は28px。 */
  size?: "row" | "compact";
  /** 渡すと、枠と入ったときの塗りをこの色にする（色で何のチェックかを示す。例: 避け方の段）。 */
  color?: string;
  /** 長押しで出す説明。 */
  usage?: string;
  ref?: Ref<HTMLButtonElement>;
}

export function Checkbox({ checked, onCheckedChange, size = "row", color, usage, ...props }: CheckboxProps) {
  return (
    <RadixCheckbox.Root
      checked={checked}
      onCheckedChange={(state) => onCheckedChange(state === true)}
      data-usage={usage}
      // p-0・min-h-0と四方の大きさは、docs/modules/frontend/frontend-design-system.mdの「`components/ui/`コンポーネント
      // 自身の自己防衛」「押せる所の広さは、部品が自分で持つ」。見た目の四角は行の高さ（36px・一段奥の行は28px）の四方の中に小さく描く。
      className={cn(
        "group flex min-h-0 shrink-0 items-center justify-center border-0 bg-transparent p-0 disabled:opacity-40",
        size === "compact" ? "size-7" : "size-9",
      )}
      {...props}
    >
      <span
        className={cn(
          "flex size-4.5 items-center justify-center rounded-sm border bg-surface",
          color === undefined &&
            "border-border-strong group-data-[state=checked]:border-accent group-data-[state=checked]:bg-accent group-data-[state=indeterminate]:border-accent group-data-[state=indeterminate]:bg-accent",
        )}
        style={
          color === undefined ? undefined : { borderColor: color, background: checked === false ? undefined : color }
        }
      >
        <RadixCheckbox.Indicator>
          {checked === "indeterminate" ? (
            <svg width="10" height="2" viewBox="0 0 10 2" fill="none" aria-hidden="true">
              <path d="M1 1H9" stroke="white" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          ) : (
            <svg width="10" height="8" viewBox="0 0 10 8" fill="none" aria-hidden="true">
              <path
                d="M1 4L3.5 6.5L9 1"
                stroke="white"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          )}
        </RadixCheckbox.Indicator>
      </span>
    </RadixCheckbox.Root>
  );
}
