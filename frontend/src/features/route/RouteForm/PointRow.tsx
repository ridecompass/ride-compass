"use client";

import { useTranslations } from "next-intl";
import type { ComponentProps, ReactNode } from "react";

import { useSheetLevel } from "@/components/BottomSheet/BottomSheet";
import { Button, EDGE_START } from "@/components/ui/Button/Button";
import { SavedPlaceIcon, SelectedSpotIcon } from "@/components/ui/icons/lucideIcons";
import { textVariants } from "@/components/ui/Text/Text";
import { chooseResultOf, placeOnMapUsage } from "@/features/route/pointNames";
import { cn } from "@/lib/cn";
import type { PointTarget } from "@/types/route";

/** 地点の一覧の行の枠（内の余白と透明な縁）。一覧の行はどれもこの枠に入れ、印と名前の列をそろえる。 */
export const POINT_ROW_FRAME = "border-(length:--spacing-row-border) border-transparent px-row-pad";

interface PointRowProps extends Omit<ComponentProps<"li">, "children"> {
  target: PointTarget;
  /** 読み上げと操作の名前に使う地点の呼び名（「出発地」「経由地2」「新しい経由地」等）。 */
  title: string;
  /** 置いた地点の名前（置いていなければ null で、`placeholder`を淡く出し、`placeholder`も空なら呼び名を淡く出す）。 */
  name: string | null;
  placeholder: string;
  /** 名前のボタンの使い方の文。 */
  usage: string;
  selected: boolean;
  mark: ReactNode;
  /** 地図で置けるか（置けない間は「地図で指定」を出さない）。 */
  placing: boolean;
  /** 保存した地点が無いか（地点を置いていない行なら☆を押せない）。 */
  noSaved: boolean;
  /** 小窓を開く（名前のボタンは探す小窓を、☆は保存した地点の小窓を開き、☆なら閉じたあとにフォーカスを戻す先を渡す）。 */
  onOpen: (kind: "search" | "saved", opener: HTMLElement | null) => void;
  /** 小窓を開かずにこの地点を選ぶ。 */
  onPlaceOnMap: () => void;
  /** 右に続ける、行ごとに違う操作。 */
  children: ReactNode;
  /** 名前の右に置き、スマホの小の段でも見せるもの（出発地の行の出発時刻の札）。 */
  end?: ReactNode;
  /** 名前の下の段に置き、スマホの小の段でも見せるもの（出発地の行の巡航速度と距離の札）。 */
  below?: ReactNode;
}

/**
 * 地点の一覧の1行: 印・名前のボタンと、右の行ごとの操作（✕・現在地・並べ替え）。選んでいる行だけ、名前の下に「地図で指定」・☆
 * （保存した地点から選ぶ・いまの地点を保存する）を出す（選んでいない行は押すと選ばれ、探す小窓にも同じ操作がある）。
 * 何の地点かは印が示すので、呼び名の文字は出さず、読み上げの名前にだけ含める。
 */
export default function PointRow({
  target,
  title,
  name,
  placeholder,
  usage,
  selected,
  mark,
  placing,
  noSaved,
  onOpen,
  onPlaceOnMap,
  children,
  end,
  below,
  className,
  ...rowProps
}: PointRowProps) {
  // 地点を置いていない行で保存した地点も無ければ、☆で選ぶ地点も保存する地点も無い。
  const t = useTranslations();
  const nothingToStar = noSaved && name === null;
  const smallSheet = useSheetLevel() === "small";
  return (
    <li
      {...rowProps}
      className={cn(
        // 選んだ行の塗りは、印と名前の左端を動かさずに板の端の側へはみ出す。
        "relative flex flex-wrap items-center gap-0.5 rounded-sm",
        POINT_ROW_FRAME,
        className,
        selected && `bg-accent-bg`,
      )}
    >
      {/* 行の全体を押す。長い名前は省かずに折り返すので、部品の縮まない形と1行の形を外し、行の高さを文字に合わせる。
          名前が読める幅を下限に持つ。高さの下限は、行の縁（上下）と合わせて一覧の行の高さにする。 */}
      <Button
        variant="menu"
        size="bare"
        className="min-h-[calc(var(--spacing-row)-2*var(--spacing-row-border))] min-w-0 flex-[1_1_12rem] shrink gap-2 text-left whitespace-normal leading-normal"
        aria-label={t("route.pointRow.name", { title, name: name ?? t("route.points.unset") })}
        aria-pressed={selected}
        onClick={() => onOpen("search", null)}
        usage={usage}
      >
        {mark}
        <span
          className={cn(
            textVariants({ variant: "body" }),
            "min-w-0 flex-auto wrap-anywhere",
            name === null && `text-muted`,
          )}
        >
          {name ?? (placeholder || title)}
        </span>
      </Button>
      {end}
      {/* 行ごとの操作は名前と同じ段の右に置く。スマホの小の段では隠し、行を押して開く小窓と中の段に任せる。 */}
      <div className="ml-auto flex flex-none items-center gap-0.5" hidden={smallSheet}>
        {children}
      </div>
      {selected && (
        <div className="flex basis-full items-center gap-2 pl-name" hidden={smallSheet}>
          {placing && (
            <Button
              variant="text"
              size="sm"
              className={EDGE_START}
              aria-label={t("route.pointRow.placeOnMap", { title })}
              onClick={onPlaceOnMap}
              usage={t("route.pointRow.placeOnMapUsage", { title, howTo: placeOnMapUsage(title) })}
            >
              <SelectedSpotIcon />
              {t("route.pointRow.placeOnMapLabel")}
            </Button>
          )}
          <Button
            variant="text"
            size="sm"
            className={placing ? undefined : EDGE_START}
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
        </div>
      )}
      {below && <div className="flex basis-full items-center gap-1 py-1 pl-name">{below}</div>}
    </li>
  );
}
