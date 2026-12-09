import { forwardRef } from "react";
import { cn } from "@/lib/cn";
import { typeRole } from "@/components/ui/Text/Text";

// 入力欄（1行・選択）の見た目。どちらも同じ枠・大きさ・フォーカスの輪を持つ。
export const controlClass = cn(
  "min-h-11 rounded-sm border border-border-strong bg-surface px-3",
  cn(typeRole.input, "text-foreground"),
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
  "read-only:bg-surface-2 read-only:text-muted disabled:opacity-50",
);

/** 記号と入力欄を1つの枠に収める欄の枠（中の入力欄は`fieldInputClass`）。入れている間は枠をアクセントの色にする。 */
export const fieldBoxClass = "rounded-sm border border-border-strong bg-surface focus-within:border-accent";

/** `fieldBoxClass`の中の入力欄。枠と輪は外の枠が持つ。 */
export const fieldInputClass = cn(
  typeRole.input,
  "min-w-0 bg-transparent text-foreground outline-none placeholder:text-muted",
);

export const Input = forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(function Input(
  { className, ...props },
  ref,
) {
  return <input ref={ref} className={cn(controlClass, className)} {...props} />;
});

export const Select = forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(function Select(
  { className, ...props },
  ref,
) {
  return <select ref={ref} className={cn(controlClass, className)} {...props} />;
});
