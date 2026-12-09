"use client";

import { useTranslations } from "next-intl";
import type { ComponentProps, ReactNode } from "react";

import { Button } from "@/components/ui/Button/Button";
import { SavedPlaceIcon, SelectedSpotIcon } from "@/components/ui/icons/lucideIcons";
import { textVariants } from "@/components/ui/Text/Text";
import { chooseResultOf, placeOnMapUsage } from "@/features/route/pointNames";
import { cn } from "@/lib/cn";
import type { PointTarget } from "@/types/route";

interface PointRowProps extends Omit<ComponentProps<"li">, "children"> {
  target: PointTarget;
  /** 読み上げと操作の名前に使う地点の呼び名（「出発地」「経由地2」「新しい経由地」等）。 */
  title: string;
  /** 置いた地点の名前（置いていなければ null で、`placeholder`を淡く出す）。 */
  name: string | null;
  placeholder: string;
  /** 名前の下に添える補足（スマホの周回の出発の行の「ゴールも同じ所」）。 */
  note?: string;
  /** 名前のボタンの使い方の文。 */
  usage: string;
  selected: boolean;
  mark: ReactNode;
  /** 地図で置けるか（置けない間は「地図で置く」を出さない）。 */
  placing: boolean;
  /** 保存した地点が無いか（地点を置いていない行なら☆を押せない）。 */
  noSaved: boolean;
  /** 小窓を開く（名前のボタンは探す小窓を、☆は保存した地点の小窓を開き、☆なら閉じたあとにフォーカスを戻す先を渡す）。 */
  onOpen: (kind: "search" | "saved", opener: HTMLElement | null) => void;
  /** 小窓を開かずにこの地点を選ぶ。 */
  onPlaceOnMap: () => void;
  /** 右に続ける、行ごとに違う操作。 */
  children: ReactNode;
}

/** 地点の一覧の1行: 印・呼び名・名前のボタンと、右の「地図で置く」・☆（保存した地点から選ぶ・いまの地点を保存する）と、行ごとの残りの操作。 */
export default function PointRow({
  target,
  title,
  name,
  placeholder,
  note,
  usage,
  selected,
  mark,
  placing,
  noSaved,
  onOpen,
  onPlaceOnMap,
  children,
  className,
  ...rowProps
}: PointRowProps) {
  // 地点を置いていない行で保存した地点も無ければ、☆で選ぶ地点も保存する地点も無い。
  const t = useTranslations();
  const nothingToStar = noSaved && name === null;
  return (
    <li
      {...rowProps}
      className={cn(
        "relative flex flex-wrap items-center gap-0.5 rounded-sm border border-transparent",
        selected && "border-[var(--color-accent)] bg-[var(--color-accent-bg)]",
        className,
      )}
    >
      {/* 行の全体を押す。中の名前を「…」で省いて縮めるので、部品の縮まない形を外し、行の高さを文字に合わせる（省いた字の下を欠かない）。
          名前が読める幅を下限に持つ。 */}
      <Button
        variant="menu"
        size="bare"
        className="min-w-0 flex-[1_1_12rem] shrink gap-1.5 pl-1.5 leading-normal"
        aria-label={t("route.pointRow.name", { title, name: name ?? t("route.points.unset") })}
        aria-pressed={selected}
        onClick={() => onOpen("search", null)}
        usage={usage}
      >
        {mark}
        <span className={cn(textVariants({ variant: "note" }), "w-12 flex-none")}>
          {target.role === "waypoint" ? t("route.pointRow.waypoint") : title}
        </span>
        <span className="flex min-w-0 flex-auto flex-col">
          <span
            className={cn(textVariants({ variant: "body" }), "truncate", name === null && "text-[var(--color-muted)]")}
          >
            {name ?? placeholder}
          </span>
          {note && <span className={cn(textVariants({ variant: "note" }), "truncate")}>{note}</span>}
        </span>
      </Button>
      {/* 右の操作は1つの組で、入らなければ組ごと次の段の右へ下げる。「地図で置く」「保存した地点」はスマホでは名前の幅が残らないので
          出さず、行を押して開く小窓（地図で置く・保存した地点を持つ）に任せる。 */}
      <div className="ml-auto flex flex-none items-center gap-0.5">
        {placing && (
          <Button
            variant="ghost"
            className="max-mobile:hidden"
            aria-label={t("route.pointRow.placeOnMap", { title })}
            onClick={onPlaceOnMap}
            usage={t("route.pointRow.placeOnMapUsage", { title, howTo: placeOnMapUsage(title) })}
          >
            <SelectedSpotIcon size={18} />
            {t("route.pointRow.placeOnMapLabel")}
          </Button>
        )}
        <Button
          variant="ghost"
          className="max-mobile:hidden"
          aria-label={t("route.search.findSaved", { title })}
          disabled={nothingToStar}
          onClick={(event) => onOpen("saved", event.currentTarget)}
          usage={
            nothingToStar
              ? t("route.pointRow.noSaved")
              : t("route.pointRow.chooseSavedUsage", {
                  result: chooseResultOf(target),
                  placed: String(name !== null),
                })
          }
        >
          <SavedPlaceIcon size={18} />
          {t("route.search.findSavedLabel")}
        </Button>
        {children}
      </div>
    </li>
  );
}
