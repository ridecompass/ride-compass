"use client";

import * as Accordion from "@radix-ui/react-accordion";
import { useState, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { DisclosureMark } from "@/components/ui/icons/marks";

// 1つだけ開閉する見出しと本文（1項目だけのRadix Accordion）。各セクションは互いに独立して開閉する。項目の層は
// display:contentsで透過させ、呼ぶ側のレイアウトに影響させない。
interface DisclosureProps {
  className?: string;
  /** 見出しの行のクラス。 */
  headerClassName?: string;
  /** 押すと開閉する部分のクラス。 */
  triggerClassName?: string;
  bodyClassName?: string;
  /** 押すと開閉する部分の中身。 */
  summary: ReactNode;
  /** 見出しの行に並べる、開閉とは別の操作（タブ・ボタン等）。トリガー（button）の外に置く（中だとbuttonの入れ子になり、
   * 押すと開閉に巻き込まれる）。 */
  trailing?: ReactNode;
  children: ReactNode;
  /** 渡すと呼ぶ側が開閉の状態を持つ（onOpenChangeと対で使う）。 */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** 一度開いた本文は、畳んでも外さずに隠し、開き直したときに中の状態を失わない（`open`を渡すときだけ効く）。開くまでは描かない。 */
  keepBody?: boolean;
  /** 見出し（開閉のトリガー）の使い方の文（`Button`の`usage`と同じ）。 */
  usage: string | null;
  /** 見出しの今の状態を、名前とは別に読み上げで添える文。 */
  description?: string;
  /** 押すと開閉する行の見出しの段（`h<段>`）。画面の見出しの並びに入らない小さな欄は`null`で、見出しにしない。 */
  heading: 2 | 3 | 4 | 5 | 6 | null;
}

const ITEM_VALUE = "content";

/** 見出しの頭に置く開閉の向きの印。閉じている間は右を向き、トリガーに`group`を付けると、開いている間は下を向く。 */
export function DisclosureChevron() {
  return (
    <DisclosureMark className="flex-shrink-0 -rotate-90 text-neutral transition-transform duration-150 group-data-[state=open]:rotate-0" />
  );
}

export default function Disclosure({
  className,
  headerClassName,
  triggerClassName,
  bodyClassName,
  summary,
  trailing,
  children,
  open,
  onOpenChange,
  keepBody = false,
  usage,
  description,
  heading,
}: DisclosureProps) {
  const Heading = heading === null ? "div" : (`h${heading}` as const);
  const [opened, setOpened] = useState(false);
  if (open && !opened) setOpened(true);
  const handleValueChange = onOpenChange ? (value: string) => onOpenChange(value === ITEM_VALUE) : undefined;

  const trigger = (
    <Accordion.Header asChild>
      <Heading className={cn("m-0 [font:inherit]", !trailing && headerClassName)}>
        <Accordion.Trigger
          className={cn("block min-h-9 w-full cursor-pointer text-left", triggerClassName)}
          data-usage={usage ?? undefined}
          aria-description={description}
        >
          {summary}
        </Accordion.Trigger>
      </Heading>
    </Accordion.Header>
  );

  return (
    <Accordion.Root
      type="single"
      collapsible
      className={className}
      value={open === undefined ? undefined : open ? ITEM_VALUE : ""}
      onValueChange={handleValueChange}
    >
      <Accordion.Item value={ITEM_VALUE} className="contents">
        {/* trailingがあるときだけ、見出しの行を包むdivを足してそこへheaderClassNameを渡す（見出しの文言に
            trailingの文言を混ぜない）。 */}
        {trailing ? (
          <div className={headerClassName}>
            {trigger}
            {trailing}
          </div>
        ) : (
          trigger
        )}
        <Accordion.Content className={bodyClassName} {...(keepBody && opened && { forceMount: true, hidden: !open })}>
          {children}
        </Accordion.Content>
      </Accordion.Item>
    </Accordion.Root>
  );
}
