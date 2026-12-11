"use client";

import { useTranslations } from "next-intl";
import { Fragment, type ReactNode, type RefObject, useRef, useState } from "react";

import { useSheetLevel } from "@/components/BottomSheet/BottomSheet";
import { List } from "@/components/ui/List/List";
import { Popover } from "@/components/ui/Popover/Popover";
import { SplitRow } from "@/components/ui/SplitRow/SplitRow";
import PointMark, { type PointMarkSize } from "@/components/PinMark/PointMark";
import PointSearch from "@/features/route/PlaceSearch/PointSearch";
import { searchFillsScreen } from "@/features/route/PlaceSearch/SearchScreen";
import type { usePlaceLookup } from "@/features/route/PlaceSearch/usePlaceLookup";
import { chooseResultOf, pointTitle } from "@/features/route/pointNames";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import { waypointsFull } from "@/features/route/usePointPlacement";
import type { SavedPlacesState } from "@/features/route/useSavedPlaces";
import { useIsMobile } from "@/hooks/useIsMobile";
import { cn } from "@/lib/cn";
import { pointCandidate } from "@/lib/placeCandidate";
import type { Coordinates, PlaceCandidate, PointTarget } from "@/types/route";

import PointRow from "./PointRow";
import { OriginResetButton, RemovePointButton, ReorderHandle } from "./PointRowActions";
import { PointPopoverAnchor, usePointPopoverFocus } from "./PointPopoverPlacement";
import { usePointRows } from "./usePointRows";
import { useReorderDrag } from "./useReorderDrag";
import WaypointAddRow from "./WaypointAddRow";
import { LoopEndRow } from "./Itinerary";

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
  /** 一覧の下の行の右に置く操作。 */
  footer?: ReactNode;
  /** 一覧の後ろに描くもの（一覧が位置の基準で、行が上に描かれる）。 */
  underlay?: ReactNode;
  /** 出発地の行の名前の右に置くもの。 */
  originEnd?: ReactNode;
  /** 出発地の行の名前の下の段に置くもの。 */
  originBelow?: ReactNode;
  /** 出発地の行のすぐ下に置く行。 */
  afterOrigin?: ReactNode;
}

/**
 * 地点の縦の一覧: 出発地 → 経由地 → 終点（目的地なら目的地、周回なら押せない「出発地へ戻る」）を並べ、最後の経由地（無ければ出発地）と終点の間に「経由地を追加」を置く。
 * 行を押すとその地点を選び、その地点の検索を開く（PC は行に付く小窓、スマホは住所・施設の検索を画面いっぱいに開き、保存した地点の
 * 小窓を行の上に開く）。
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
  footer,
  underlay,
  originEnd,
  originBelow,
  afterOrigin,
}: PointListProps) {
  const t = useTranslations();
  const isMobile = useIsMobile();
  // スマホの小の段は出発地と終点だけを見せる（経由地を見る・足すのは中の段）。
  const smallSheet = useSheetLevel() === "small";
  const { loop, waypoints, removeWaypoint, reorderPoints, clearDestination } = conditions;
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

  const { targets, rowNames, isSelected, selectedPlaced } = usePointRows({
    conditions,
    origin,
    originManual,
    originLocated,
    originFound,
  });

  // 置いていない目的地の行は動かせないが、経由地をそこへ動かすと目的地になる。
  const count = targets.length;
  const first = originLocated ? 0 : 1;
  const movable = (index: number) => index >= first && rowNames[index] !== null && count - first >= 2;

  const listRef = useRef<HTMLOListElement>(null);
  const focus = usePointPopoverFocus(listRef);
  const rowRects = () =>
    [...(listRef.current?.querySelectorAll("[data-point-row]") ?? [])].map((row) => row.getBoundingClientRect());
  const drag = useReorderDrag({ count, first, onReorder: (from, to) => reorderPoints(from, to, origin) });

  const full = waypointsFull(waypoints);
  const newWaypoint: PointTarget = { role: "waypoint", index: null };
  const adding = isSelected(newWaypoint) && !full;
  const popover = searching && !searchFillsScreen(isMobile, opened === "saved");

  const markOf = (target: PointTarget, size: PointMarkSize) => (
    <PointMark
      role={target.role}
      label={target.role === "waypoint" ? String((target.index ?? waypoints.length) + 1) : undefined}
      originLocated={originLocated}
      size={size}
      className="relative"
    />
  );
  const openSearch = (kind: "search" | "saved", target: PointTarget, opener: HTMLElement | null) => {
    focus.remember(opener);
    conditions.selectPoint(target);
    setOpened(kind);
  };

  // 行の共通の操作（名前のボタン・地図で置く・☆）に渡すもの。
  const rowOf = (target: PointTarget) => ({
    target,
    selected: isSelected(target),
    mark: markOf(target, "mark"),
    placing,
    noSaved: savedPlaces.places.length === 0,
    onOpen: (kind: "search" | "saved", opener: HTMLElement | null) => openSearch(kind, target, opener),
    onPlaceOnMap: () => {
      conditions.selectPoint(target);
      setOpened(null);
    },
  });

  // 足そうとしている経由地の行と「経由地を追加」は、最後の経由地（無ければ出発地）のすぐ下（終点の手前）に出す。
  const addRow = (
    <WaypointAddRow
      key="add"
      row={rowOf(newWaypoint)}
      adding={adding}
      full={full}
      howToPlace={howToPlace}
      onAdd={() => conditions.selectPoint(newWaypoint)}
      onCancel={() => {
        setOpened(null);
        conditions.selectPoint({ role: "origin" });
      }}
    />
  );

  return (
    // 小窓を開いている間は外の操作を止める（地図のタップは小窓を閉じるだけで、選んだ地点を置かない。置くのは閉じてから）。
    <Popover
      modal
      open={popover}
      onOpenChange={(next) => {
        if (!next) closeSearch();
      }}
    >
      {/* 行の塗りの内の余白と枠の分だけ一覧を板の端の左へ出し、印を板の端に、名前を名前の列にそろえる（塗りが左へはみ出す）。
          右へは出さない: 右へ出た分は親の中身の幅に数えられ、親が横にはみ出す。 */}
      <List ordered ref={listRef} aria-label={t("route.pointList.order")} className="relative -ml-row-edge">
        {underlay}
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
              end={isOrigin && originEnd}
              below={isOrigin && originBelow}
              ref={isOrigin ? originRowRef : undefined}
              tabIndex={asked ? -1 : undefined}
              data-point-row
              data-asked={asked}
              hidden={target.role === "waypoint" && smallSheet}
              className={cn(
                asked && "border-warning! inset-ring inset-ring-warning",
                drag.dragging === index
                  ? `z-10 bg-surface shadow-float`
                  : drag.dragging !== null && "transition-transform",
              )}
              style={{ translate: `0 ${drag.offsetOf(index)}px` }}
            >
              {isOrigin ? (
                <OriginResetButton disabled={originAtHere} onClick={onOriginReset} />
              ) : (
                <RemovePointButton
                  target={target}
                  title={title}
                  disabled={name === null}
                  onClick={() => (target.role === "destination" ? clearDestination() : removeWaypoint(index - 1))}
                />
              )}
              <ReorderHandle
                title={title}
                disabled={!movable(index)}
                drag={drag}
                onPress={(event) => drag.press(index, event, rowRects())}
              />
            </PointRow>
          );
          const rows: ReactNode[] = [row];
          if (index === 0 && afterOrigin) rows.push(<Fragment key="afterOrigin">{afterOrigin}</Fragment>);
          if (index === waypoints.length) rows.push(addRow);
          return rows;
        })}
        {loop && <LoopEndRow />}
      </List>
      {footer && !smallSheet && <SplitRow start={null} end={footer} />}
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
