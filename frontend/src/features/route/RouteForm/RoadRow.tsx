"use client";

import { useTranslations } from "next-intl";
import type { ComponentProps, ReactNode } from "react";
import { ArrowLeftRight, Lock } from "lucide-react";

import { Badge } from "@/components/ui/Badge/Badge";
import { Button } from "@/components/ui/Button/Button";
import { inkOf, textVariants } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";
import palette from "@/types/generated/palette.json";

import { POINT_ROW_FRAME } from "./PointRow";

interface RoadRowProps extends Omit<ComponentProps<"li">, "children"> {
  /** 読み上げと操作の名前に使う呼び名（「経由地2」）。 */
  title: string;
  /** 道の名前（道の長さ）。 */
  name: string;
  mark: ReactNode;
  /** 選んでいる候補がこの道の通れない所を近くの道でつないだ数（分からなければnull）。 */
  joins: number | null;
  /** 道をつないでいる間か（逆向きを押せない）。 */
  connecting: boolean;
  onReverse: () => void;
  /** 右に続ける操作（✕・並べ替え）。 */
  children: ReactNode;
}

/**
 * 地点の一覧の、必ず通る道の行: 印・道の名前・「必ず」の札・つないだ数と、右の逆向き・行の操作。道は検索で置き直せないので、行は押せない。
 */
export default function RoadRow({
  title,
  name,
  mark,
  joins,
  connecting,
  onReverse,
  children,
  className,
  ...rowProps
}: RoadRowProps) {
  const t = useTranslations("route.pointList");
  return (
    <li
      {...rowProps}
      data-state={joins !== null && joins > 0 ? "joined" : undefined}
      className={cn("relative flex flex-wrap items-center gap-0.5 rounded-sm", POINT_ROW_FRAME, className)}
    >
      <span className="flex min-h-[calc(var(--spacing-row)-2*var(--spacing-row-border))] min-w-0 flex-[1_1_10rem] items-center gap-2">
        {mark}
        <span className={cn(textVariants({ variant: "body" }), "min-w-0 wrap-anywhere")}>{name}</span>
        <Badge
          variant="muted"
          className="gap-0.5 [&_svg]:size-3"
          style={{ color: inkOf(palette.semantic.pin_waypoint) }}
        >
          <Lock aria-hidden="true" />
          {t("roadMust")}
        </Badge>
        {joins !== null && joins > 0 && <Badge variant="warning">{t("roadJoins", { count: String(joins) })}</Badge>}
      </span>
      <div className="ml-auto flex flex-none items-center gap-0.5">
        <Button
          variant="ghost"
          size="iconSm"
          className="flex-none"
          aria-label={t("reverseRoad", { title })}
          disabled={connecting}
          onClick={onReverse}
          usage={t("reverseRoadUsage")}
        >
          <ArrowLeftRight />
        </Button>
        {children}
      </div>
    </li>
  );
}
