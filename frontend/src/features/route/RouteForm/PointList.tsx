"use client";

import { useTranslations } from "next-intl";
import { type ReactNode, type RefObject, useRef, useState } from "react";

import { SHEET_SMALL_HIDDEN } from "@/components/BottomSheet/BottomSheet";
import { List } from "@/components/ui/List/List";
import { Button, EDGE_START } from "@/components/ui/Button/Button";
import { LocateIcon, LoopRouteIcon } from "@/components/ui/icons/icons";
import { ReorderHandleIcon } from "@/components/ui/icons/lucideIcons";
import { Popover } from "@/components/ui/Popover/Popover";
import { SplitRow } from "@/components/ui/SplitRow/SplitRow";
import { textVariants } from "@/components/ui/Text/Text";
import PointMark from "@/components/PinMark/PointMark";
import PointSearch from "@/features/route/PlaceSearch/PointSearch";
import { searchFillsScreen } from "@/features/route/PlaceSearch/SearchScreen";
import type { usePlaceLookup } from "@/features/route/PlaceSearch/usePlaceLookup";
import { chooseResultOf, pointNames, pointTitle } from "@/features/route/pointNames";
import { waypointsFull, type GenerationConditionsState } from "@/features/route/useGenerationConditions";
import { usePlaceAreas } from "@/features/route/usePlaceAreas";
import type { SavedPlacesState } from "@/features/route/useSavedPlaces";
import { cn } from "@/lib/cn";
import { pointCandidate } from "@/lib/placeCandidate";
import type { Coordinates, PlaceCandidate, PointTarget } from "@/types/route";

import PointRow from "./PointRow";
import { PointPopoverAnchor, usePointPopoverFocus } from "./PointPopoverPlacement";
import { useReorderDrag } from "./useReorderDrag";
import { RemoveMark } from "@/components/ui/icons/marks";

type PointListConditions = Pick<
  GenerationConditionsState,
  | "loop"
  | "waypoints"
  | "removeWaypoint"
  | "reorderPoints"
  | "destination"
  | "clearDestination"
  | "selectedPoint"
  | "selectPoint"
  | "foundAt"
>;

export interface PointListProps {
  conditions: PointListConditions;
  /** 出発地の位置（現在地か、地図で置いた地点）。 */
  origin: Coordinates;
  /** 出発地を地図で置き直してあるか（falseなら現在地のまま）。 */
  originManual: boolean;
  /** 出発地が実際の位置か（現在地を取れたか、地図で置いたか）。falseの間は印を灰色にし、名前の所で置き方を言う。 */
  originLocated: boolean;
  /** 出発地が、最後に取れた現在地にあるか（真なら「出発地を現在地に戻す」を押せなくする）。 */
  originAtHere: boolean;
  /** 出発地が仮の地点のまま「生成」を押した回数（0なら求めていない）。求めている間は出発地の行を強調し、`originRowRef`の行が
   * フォーカスを受けられるようにする。 */
  originAsks: number;
  /** 出発地の行（求めたときに呼ぶ側がフォーカスを移す）。 */
  originRowRef: RefObject<HTMLLIElement | null>;
  /** 出発地を現在地へ戻す（現在地の取得もこの操作が兼ねる）。 */
  onOriginReset: () => void;
  /** 出発地が、探して置いたときの位置のままなら、その候補。 */
  originFound: PlaceCandidate | null;
  /** 最後に取れた現在地（取れていなければnull）。検索の「現在地」で、出発地以外の地点にも置く。 */
  here: Coordinates | null;
  /** 地点の検索の欄の中身と候補の引き方。 */
  lookup: ReturnType<typeof usePlaceLookup>;
  /** 探した・保存した地点を、その地点に置く。 */
  onPlace: (target: PointTarget, candidate: PlaceCandidate) => void;
  /** 保存した地点（検索の打つ前に出し、候補の☆で保存する）。 */
  savedPlaces: SavedPlacesState;
  /** 地図をタップすると選んでいる地点を置けるか（置けない間は、置き方の文と小窓の「地図で指定」から地図を外す）。 */
  placing: boolean;
  /**
   * スマホで描くときの、「経由地を追加」と同じ行の右に置く操作。無ければ PC の形で描く（スマホは住所・施設の検索を画面いっぱいに開き、
   * 保存した地点の小窓を行の上に開く。PC はどちらも行の右の小窓）。
   */
  mobile?: { footer: ReactNode };
}

type PointNamesSource = Pick<PointListProps, "origin" | "originManual" | "originLocated" | "originFound"> & {
  conditions: Pick<PointListConditions, "waypoints" | "destination" | "foundAt">;
};

/** 地点の名前（名前を持たない地点は、位置から引いた辺りで呼ぶ）と、位置から辺りを返す関数。 */
export function usePointNames({ conditions, origin, originManual, originLocated, originFound }: PointNamesSource) {
  const { waypoints, destination, foundAt } = conditions;
  const originPlaced = originLocated ? origin : null;
  const areaOf = usePlaceAreas([originPlaced, ...waypoints, destination].filter((point) => point !== null));
  const names = pointNames({
    waypoints,
    destination,
    foundAt,
    originFound,
    originManual,
    originLocated,
    areas: { origin, areaOf },
  });
  return { names, areaOf };
}

/**
 * 地点の縦の一覧: 見出し「地点」の右に「経由地を追加」を置き、その下に出発地 → 経由地 → 終点（目的地なら目的地、周回なら押せない
 * 「出発地へ戻る」）を点線でつなぐ。行を押すとその地点を選び、その地点の検索を開く（PC は行に付く小窓、スマホは画面いっぱい）。
 * 検索を閉じている間は、地図をタップすると選んだ地点を置く。
 * 経由地と目的地は右の✕で消し、つまみを押さえて上下へ動かすと通る順を入れ替える（一番上が出発地、一番下が目的地）。
 * 「経由地を追加」は目的地の手前に足す経由地の行を出す（ほかの行と同じく、名前で探すか、地図で置くか、保存した地点から選ぶ）。
 * 行の「地図で指定」は小窓を開かずにその地点を選び（地図をタップすると置く）、☆は保存した地点だけの小窓を開く。
 */
export default function PointList({
  conditions,
  origin,
  originManual,
  originLocated,
  originAtHere,
  originAsks,
  originRowRef,
  onOriginReset,
  originFound,
  here,
  lookup,
  onPlace,
  savedPlaces,
  placing,
  mobile,
}: PointListProps) {
  const t = useTranslations();
  const isMobile = mobile !== undefined;
  const { loop, waypoints, removeWaypoint, reorderPoints, destination, clearDestination, foundAt } = conditions;
  const selected = conditions.selectedPoint;
  // 開いている小窓（住所・施設で探すか、保存した地点から選ぶか）。閉じていれば null。
  const [opened, setOpened] = useState<"search" | "saved" | null>(null);
  const searching = opened !== null;
  // 置き方の文。見える文（出発地が仮の地点のままの間の出発地の行と、足そうとしている経由地の行の名前の所）と使い方の文が読み、
  // 地図で置けない間は地図を言わない。
  const howToPlace = {
    short: t("route.pointList.howToPlaceShort", { placing: String(placing) }),
    sentence: t("route.pointList.howToPlaceSentence", { placing: String(placing) }),
  };

  function closeSearch() {
    lookup.clear();
    setOpened(null);
  }

  const originPlaced = originLocated ? origin : null;
  const { names, areaOf } = usePointNames({ conditions, origin, originManual, originLocated, originFound });

  // 並べ替える行（出発地・経由地・目的地）。置いていない目的地は空の行で、動かせないが、経由地をそこへ動かすと目的地になる。
  const targets: PointTarget[] = [
    { role: "origin" },
    ...waypoints.map((_, index) => ({ role: "waypoint" as const, index })),
    ...(loop ? [] : [{ role: "destination" as const }]),
  ];
  const rowNames: (string | null)[] = [
    originLocated ? names.origin : null,
    ...names.waypoints,
    ...(loop ? [] : [destination === null ? null : names.destination]),
  ];
  const rowPoints: (Coordinates | null)[] = [originPlaced, ...waypoints, ...(loop ? [] : [destination])];
  const count = targets.length;
  const first = originLocated ? 0 : 1;
  const movable = (index: number) => index >= first && rowNames[index] !== null && count - first >= 2;

  const listRef = useRef<HTMLOListElement>(null);
  const focus = usePointPopoverFocus(listRef);
  const rowRects = () =>
    [...(listRef.current?.querySelectorAll("[data-point-row]") ?? [])].map((row) => row.getBoundingClientRect());
  const drag = useReorderDrag({ count, first, onReorder: (from, to) => reorderPoints(from, to, origin) });

  const isSelected = (target: PointTarget) =>
    target.role === selected.role &&
    (target.role !== "waypoint" || (selected.role === "waypoint" && target.index === selected.index));

  const full = waypointsFull(waypoints);
  const newWaypoint: PointTarget = { role: "waypoint", index: null };
  const adding = isSelected(newWaypoint) && !full;
  const popover = searching && !searchFillsScreen(isMobile, opened === "saved");

  const markOf = (target: PointTarget, size: number) => (
    <PointMark
      role={target.role}
      label={target.role === "waypoint" ? String((target.index ?? waypoints.length) + 1) : undefined}
      originLocated={originLocated}
      size={size}
      className="relative"
    />
  );
  const selectedIndex = targets.findIndex(isSelected);
  // 選んでいる行に置いている地点を、保存する形で（探して置いた地点はその候補のまま、地図で置いた地点は辺りを名前と辺りにする）。
  const selectedPlaced = ((): PlaceCandidate | null => {
    const at = selectedIndex < 0 ? null : rowPoints[selectedIndex];
    const name = selectedIndex < 0 ? null : rowNames[selectedIndex];
    if (at === null || name === null) return null;
    const found = selected.role === "origin" ? originFound : foundAt(at);
    if (found !== null) return found;
    const area = areaOf(at);
    return pointCandidate(at, area ?? name, area);
  })();

  const openSearch = (kind: "search" | "saved", target: PointTarget, opener: HTMLElement | null) => {
    focus.remember(opener);
    conditions.selectPoint(target);
    setOpened(kind);
  };

  // 行の共通の操作（名前のボタン・地図で置く・☆）に渡すもの。
  const rowOf = (target: PointTarget) => ({
    target,
    selected: isSelected(target),
    mark: markOf(target, 22),
    placing,
    noSaved: savedPlaces.places.length === 0,
    onOpen: (kind: "search" | "saved", opener: HTMLElement | null) => openSearch(kind, target, opener),
    onPlaceOnMap: () => {
      conditions.selectPoint(target);
      setOpened(null);
    },
  });

  const newRow = adding && (
    <PointRow
      key="new"
      {...rowOf(newWaypoint)}
      className={SHEET_SMALL_HIDDEN}
      title={t("route.points.newWaypoint")}
      name={null}
      placeholder={t("route.pointList.newWaypointPlaceholder", { howToPlace: howToPlace.short })}
      usage={t("route.pointList.newWaypointUsage", { howToPlace: howToPlace.sentence })}
    >
      <Button
        variant="ghost"
        size="iconSm"
        className="flex-none"
        aria-label={t("route.pointList.cancelAdding")}
        onClick={() => {
          setOpened(null);
          conditions.selectPoint({ role: "origin" });
        }}
        usage={t("route.pointList.cancelAddingUsage")}
      >
        <RemoveMark />
      </Button>
      <span className="size-7 flex-none" />
    </PointRow>
  );

  const addWaypoint = {
    disabled: full,
    onClick: () => conditions.selectPoint(newWaypoint),
    usage: full
      ? t("route.pointList.waypointsFull")
      : t("route.pointList.addWaypointUsage", { placing: String(placing) }),
  };

  return (
    // 小窓を開いている間は外の操作を止める（地図のタップは小窓を閉じるだけで、選んだ地点を置かない。置くのは閉じてから）。
    <Popover
      modal
      open={popover}
      onOpenChange={(next) => {
        if (!next) closeSearch();
      }}
    >
      {/* スマホは見出しを持たず、「経由地を追加」を一覧の下の行にする。 */}
      {!isMobile && (
        <SplitRow
          className="mb-0.5"
          start={<span className={textVariants({ variant: "note" })}>{t("route.pointList.heading")}</span>}
          end={
            <Button variant="text" size="sm" {...addWaypoint}>
              {t("route.pointList.addWaypoint")}
            </Button>
          }
        />
      )}
      {/* 行の塗りの内の余白と枠の分だけ一覧を板の端の左へ出し、印を板の端に、名前を名前の列にそろえる（塗りが左へはみ出す）。
          右へは出さない: 右へ出た分は親の中身の幅に数えられ、親が横にはみ出す。 */}
      <List ordered ref={listRef} aria-label={t("route.pointList.order")} className="relative -ml-2.25">
        {/* 地点の印をつなぐ点線（印の真ん中の縦の線）。スマホは引かない。 */}
        {!isMobile && (
          <span
            aria-hidden="true"
            className="absolute top-4.5 bottom-4.5 left-4.5 border-l-2 border-dotted border-border-strong"
          />
        )}
        {targets.map((target, index) => {
          const title = pointTitle(target);
          const name = rowNames[index];
          const isOrigin = target.role === "origin";
          const asked = isOrigin && originAsks > 0;
          const row = (
            <PointRow
              key={index}
              {...rowOf(target)}
              title={title}
              name={name}
              placeholder={isOrigin ? t("route.pointList.originPlaceholder", { howToPlace: howToPlace.short }) : ""}
              usage={t("route.pointList.rowUsage", { title, howToPlace: howToPlace.sentence })}
              ref={isOrigin ? originRowRef : undefined}
              tabIndex={asked ? -1 : undefined}
              data-point-row
              data-asked={asked}
              className={cn(
                // 経由地はスマホの小の段では出さない（出発地と終点だけを見せ、足すのも中の段）。
                target.role === "waypoint" && SHEET_SMALL_HIDDEN,
                asked && "border-warning! inset-ring inset-ring-warning",
                drag.dragging === index
                  ? `z-10 bg-surface shadow-float`
                  : drag.dragging !== null && "transition-transform",
              )}
              style={{ translate: `0 ${drag.offsetOf(index)}px` }}
            >
              {isOrigin ? (
                <Button
                  variant="ghost"
                  size="iconSm"
                  className="flex-none"
                  aria-label={t("route.pointList.resetOrigin")}
                  disabled={originAtHere}
                  onClick={onOriginReset}
                  usage={t("route.pointList.resetOriginUsage")}
                >
                  <LocateIcon />
                </Button>
              ) : (
                <Button
                  variant="ghost"
                  size="iconSm"
                  className="flex-none"
                  aria-label={t("route.pointList.remove", { title })}
                  disabled={name === null}
                  onClick={() => (target.role === "destination" ? clearDestination() : removeWaypoint(index - 1))}
                  usage={t("route.pointList.removeUsage", {
                    title,
                    waypoint: String(target.role === "waypoint"),
                  })}
                >
                  <RemoveMark />
                </Button>
              )}
              <Button
                variant="ghost"
                size="iconSm"
                className="flex-none touch-none select-none [-webkit-touch-callout:none]"
                aria-label={t("route.pointList.move", { title })}
                disabled={!movable(index)}
                onPointerDown={(event) => drag.press(index, event, rowRects())}
                onPointerMove={drag.move}
                onPointerUp={drag.release}
                onPointerCancel={drag.cancel}
                usage={t("route.pointList.moveUsage")}
              >
                <ReorderHandleIcon />
              </Button>
            </PointRow>
          );
          // 足そうとしている経由地の行は、最後の経由地（無ければ出発地）のすぐ下（目的地の手前）に出す。
          const rows = [row];
          if (index === waypoints.length && newRow) rows.push(newRow);
          return rows;
        })}
        {loop && (
          <li className="relative flex min-h-9 items-center gap-2 border border-transparent px-2">
            <span className="relative inline-flex size-mark flex-none items-center justify-center rounded-full bg-surface text-muted">
              <LoopRouteIcon size={16} />
            </span>
            <span className={cn(textVariants({ variant: "body" }), "text-muted min-w-0 flex-auto truncate")}>
              {t("route.pointList.backToOrigin")}
            </span>
          </li>
        )}
      </List>
      {mobile && (
        <SplitRow
          className={SHEET_SMALL_HIDDEN}
          start={
            <Button variant="text" size="sm" className={EDGE_START} {...addWaypoint}>
              {t("route.pointList.addWaypoint")}
            </Button>
          }
          end={mobile.footer}
        />
      )}
      {popover && <PointPopoverAnchor listRef={listRef} />}
      {searching && (
        <PointSearch
          title={pointTitle(selected)}
          savedOnly={opened === "saved"}
          mark={markOf(selected, 20)}
          chooseResult={chooseResultOf(selected)}
          lookup={lookup}
          savedPlaces={savedPlaces}
          isMobile={isMobile}
          placing={placing}
          placed={selectedPlaced}
          onChoose={(candidate) => onPlace(selected, candidate)}
          here={here}
          onHere={
            selected.role === "origin"
              ? originAtHere
                ? null
                : onOriginReset
              : here === null
                ? null
                : () => onPlace(selected, pointCandidate(here, t("common.here")))
          }
          onClose={closeSearch}
          onCloseAutoFocus={focus.restore}
        />
      )}
    </Popover>
  );
}
