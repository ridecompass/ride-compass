import * as RadixCheckbox from "@radix-ui/react-checkbox";

import type { MapIconComponent } from "@/components/ui/icons/icons";
import { cn } from "@/lib/cn";

interface CheckboxProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  /** 押せない理由の印。渡すと押せなくし、四角の代わりにこの印を四角と同じ大きさで出す（入っているかは読み上げにだけ残る）。 */
  unavailableIcon?: MapIconComponent;
  "aria-label"?: string;
  "aria-description"?: string;
}

export function Checkbox({
  checked,
  onCheckedChange,
  disabled,
  unavailableIcon: UnavailableIcon,
  ...props
}: CheckboxProps) {
  return (
    <RadixCheckbox.Root
      checked={checked}
      onCheckedChange={(state) => onCheckedChange(state === true)}
      // p-0・min-h-0とsize-9は、docs/modules/frontend/frontend-design-system.mdの「`components/ui/`コンポーネント
      // 自身の自己防衛」「押せる所の広さは、部品が自分で持つ」。見た目の四角は行の高さ（36px）の四方の中に小さく描く。
      // 押せない理由の印は、透かさずうすい色の語で塗る（透かすと暗い地で輪郭の対比が足りない）。
      className={cn(
        "group flex size-9 min-h-0 shrink-0 items-center justify-center border-0 bg-transparent p-0",
        !UnavailableIcon && "disabled:opacity-40",
      )}
      disabled={disabled || UnavailableIcon !== undefined}
      {...props}
    >
      {UnavailableIcon ? (
        <span aria-hidden="true" className="flex size-4.5 items-center justify-center text-muted">
          <UnavailableIcon size={18} />
        </span>
      ) : (
        <span className="flex size-4.5 items-center justify-center rounded-sm border border-border-strong bg-surface group-data-[state=checked]:border-accent group-data-[state=checked]:bg-accent">
          <RadixCheckbox.Indicator>
            <svg width="10" height="8" viewBox="0 0 10 8" fill="none" aria-hidden="true">
              <path
                d="M1 4L3.5 6.5L9 1"
                stroke="white"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </RadixCheckbox.Indicator>
        </span>
      )}
    </RadixCheckbox.Root>
  );
}
