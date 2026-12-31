"use client";

import { Check } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { Button, buttonVariants, EDGE_START } from "@/components/ui/Button/Button";
import { cn } from "@/lib/cn";

/** 進む段の1つ。 */
export interface Stage {
  key: string;
  name: string;
  icon: ReactNode;
  /** 済んだか。 */
  done: boolean;
  /** 押してその段へ移る操作。無ければ、進んだ所を見せるだけの段。 */
  press?: { usage: string; disabled: boolean; onClick: () => void };
}

/** 帯の操作のボタン。押せない間は青い文字の見た目をやめ、押せる操作だけを目立たせる。右端のボタンは、文字の右端を帯の端にそろえる。 */
export function StageAction(props: Omit<ComponentProps<typeof Button>, "variant" | "size" | "className">) {
  return <Button variant={props.disabled ? "ghost" : "text"} size="sm" className="last:pr-0" {...props} />;
}

/** 今することの1行と、選んでいるものを直す操作。 */
export function StageTask({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex min-h-7 items-center">
      <p className="text-body m-0 min-w-0 flex-1 font-semibold" aria-live="polite">
        {children}
      </p>
      <div className="flex flex-none">{actions}</div>
    </div>
  );
}

/** 段の丸の中の記号と名前。 */
function StageMark({ stage: { icon, name, done }, current }: { stage: Stage; current: boolean }) {
  return (
    <>
      <span
        className={cn(
          "text-hint grid size-6 place-items-center rounded-full border-2 border-current",
          done && "bg-accent-soft",
          current && "border-accent bg-accent text-white ring-3 ring-accent-soft",
        )}
      >
        {done ? <Check /> : icon}
      </span>
      <span className={cn(current && "font-bold")}>{name}</span>
    </>
  );
}

/** 地図で順に進める作業の帯: 抜ける口（`exit`）と全体への操作（`actions`）の行、進む段の行、今することの行（`task`）。段は進む順に線でつなぎ、
 * 済んだ段に印を付け、今する段（`current`。どれでもなければ null）だけを塗る。 */
export function StageBar({
  exit,
  actions,
  mode,
  label,
  stages,
  current,
  add,
  task,
}: {
  exit: ReactNode;
  actions: ReactNode;
  /** 段の並びを替える切り替え。 */
  mode?: ReactNode;
  /** 段の並びの読み上げの名前。 */
  label: string;
  stages: readonly Stage[];
  current: string | null;
  /** 最後の段の右に置く、始めの段へ戻って次の1つを足す口。 */
  add?: ReactNode;
  task: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center justify-between">
        {exit}
        <div className="ml-auto flex">{actions}</div>
      </div>
      {mode}
      <div className="flex items-center gap-1">
        <ol aria-label={label} className={cn("my-0 flex min-w-0 flex-1 list-none p-0", EDGE_START)}>
          {stages.map((stage, i) => {
            const isCurrent = stage.key === current;
            const mark = <StageMark stage={stage} current={isCurrent} />;
            const last = i === stages.length - 1;
            const edge = last && !add && "last:pr-0";
            return (
              <li
                key={stage.key}
                aria-current={isCurrent && stage.press === undefined ? "step" : undefined}
                className={cn(
                  "flex items-center",
                  !last && "flex-auto after:h-0.75 after:flex-1 after:rounded-xs after:bg-border",
                  !last && stage.done && "after:bg-accent",
                )}
              >
                {stage.press ? (
                  <Button
                    variant={stage.press.disabled ? "ghost" : "text"}
                    size="xs"
                    className={cn(edge)}
                    aria-current={isCurrent ? "step" : undefined}
                    {...stage.press}
                  >
                    {mark}
                  </Button>
                ) : (
                  <span
                    className={cn(
                      buttonVariants({ variant: "ghost", size: "xs" }),
                      "cursor-default",
                      edge,
                      isCurrent || stage.done ? "text-accent-text" : "opacity-50",
                    )}
                  >
                    {mark}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
        {add}
      </div>
      {task}
    </div>
  );
}
