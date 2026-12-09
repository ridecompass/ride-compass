"use client";

import { useTranslations } from "next-intl";
import type { ComponentProps, ReactNode } from "react";

import { Button } from "@/components/ui/Button/Button";
import { SavedPlaceIcon, SelectedSpotIcon } from "@/components/ui/icons/lucideIcons";
import { leading, textVariants, tone } from "@/components/ui/Text/Text";
import { chooseResultOf, placeOnMapUsage } from "@/features/route/pointNames";
import { cn } from "@/lib/cn";
import type { PointTarget } from "@/types/route";
import { shape, surface } from "@/components/ui/surface";

interface PointRowProps extends Omit<ComponentProps<"li">, "children"> {
  target: PointTarget;
  /** 読み上げと操作の名前に使う地点の呼び名（「出発地」「経由地2」「新しい経由地」等）。 */
  title: string;
  /** 置いた地点の名前（置いていなければ null で、`placeholder`を淡く出す）。 */
  name: string | null;
  placeholder: string;
  /** 名前のボタンの右に置く、行の値を変える操作（終点の行の距離）。スマホの小の段でも隠さない。 */
  aside?: ReactNode;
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
  aside,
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
        "relative flex flex-wrap items-center gap-0.5 border border-transparent",
        shape.box,
        className,
        selected && `${surface.selected}`,
      )}
    >
      {/* 行の全体を押す。長い名前は省かずに折り返すので、部品の縮まない形と1行の形を外し、行の高さを文字に合わせる。
          名前が読める幅を下限に持つ。 */}
      <Button
        variant="menu"
        size="bare"
        className={cn("min-w-0 flex-[1_1_12rem] shrink gap-1.5 pl-1.5 text-left whitespace-normal", leading.normal)}
        aria-label={t("route.pointRow.name", { title, name: name ?? t("route.points.unset") })}
        aria-pressed={selected}
        onClick={() => onOpen("search", null)}
        usage={usage}
      >
        {mark}
        <span className={cn(textVariants({ variant: "note" }), "w-12 flex-none")}>
          {target.role === "waypoint" ? t("route.pointRow.waypoint") : title}
        </span>
        <span
          className={cn(
            textVariants({ variant: "body" }),
            "min-w-0 flex-auto wrap-anywhere",
            name === null && `${tone.muted}`,
          )}
        >
          {name ?? placeholder}
        </span>
      </Button>
      {aside}
      {/* 右の操作は1つの組で、入らなければ組ごと次の段の右へ下げ（スマホの幅では名前の下の段に並ぶ）、1段にも入らなければ組の中で
          折り返す。スマホの小の段では隠し、行を押して開く小窓と中の段に任せる。 */}
      <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-0.5 group-data-[level=small]/sheet:hidden">
        {placing && (
          <Button
            variant="ghost"
            aria-label={t("route.pointRow.placeOnMap", { title })}
            onClick={onPlaceOnMap}
            usage={t("route.pointRow.placeOnMapUsage", { title, howTo: placeOnMapUsage(title) })}
          >
            <SelectedSpotIcon />
            {t("route.pointRow.placeOnMapLabel")}
          </Button>
        )}
        <Button
          variant="ghost"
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
          <SavedPlaceIcon />
          {t("route.search.findSavedLabel")}
        </Button>
        {children}
      </div>
    </li>
  );
}
