"use client";

import { useTranslations } from "next-intl";
import { type ReactNode, type RefObject, useRef, useState } from "react";

import { List } from "@/components/ui/List/List";
import { Popover } from "@/components/ui/Popover/Popover";
import PointMark, { type PointMarkSize } from "@/components/PinMark/PointMark";
import PointSearch from "@/features/route/PlaceSearch/PointSearch";
import { searchFillsScreen } from "@/features/route/PlaceSearch/SearchScreen";
import type { usePlaceLookup } from "@/features/route/PlaceSearch/usePlaceLookup";
import { chooseResultOf, pointTitle } from "@/features/route/pointNames";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import { isDrawnRoad, waypointsFull } from "@/features/route/usePointPlacement";
import type { RoadWaypoints } from "@/features/route/useRoadWaypoints";
import type { SavedPlacesState } from "@/features/route/useSavedPlaces";
import { useIsMobile } from "@/hooks/useIsMobile";
import { cn } from "@/lib/cn";
import { pointCandidate } from "@/lib/placeCandidate";
import type { Coordinates, PlaceCandidate, PointTarget } from "@/types/route";

import PointRow from "./PointRow";
import RoadRow from "./RoadRow";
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
  /** 出発地が仮の地点のまま「生成」を押し、まだ出発地が分からないか。真の間は出発地の行を強調し、`originRowRef`の行が
   * フォーカスを受けられるようにする。 */
  originAsked: boolean;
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
  /** 経由地の必ず通る道の、つないだ数と逆向きにする操作。 */
  roads: Pick<RoadWaypoints, "roads" | "connecting" | "failure" | "reverse">;
  /** 一覧の後ろに描くもの（一覧が位置の基準で、行が上に描かれる）。 */
  underlay?: ReactNode;
}

/**
 * 地点の縦の一覧: 出発地 → 経由地 → 終点（目的地なら目的地、周回なら押せない「出発地へ戻る」）を並べ、最後の経由地（無ければ出発地）と終点の間に「経由地を追加」を置く。
 * 行を押すとその地点を選び、その地点の検索を開く（PC は行に付く小窓、スマホは住所・施設の検索を画面いっぱいに開き、保存した地点の
 * 小窓を行の上に開く）。
 * 経由地と目的地は右の✕で消し、つまみを押さえて上下へ動かすと通る順を入れ替える（一番上が出発地、一番下が目的地）。
 * 「経由地を追加」は目的地の手前に足す経由地の行を出す（ほかの行と同じく、名前で探すか、保存した地点から選ぶ）。
 * 行の☆は保存した地点だけの小窓を開く。経由地の必ず通る道の行は押せず、右の⇆で道の向きを逆にする。
 */
export default function PointList({
  conditions,
  origin,
  originManual,
  originLocated,
  originAtHere,
  originAsked,
  originRowRef,
  onOriginReset,
  originFound,
  here,
  lookup,
  onPlace,
  savedPlaces,
  roads,
  underlay,
}: PointListProps) {
  const t = useTranslations();
  const isMobile = useIsMobile();
  const { loop, waypoints, removeWaypoint, reorderPoints, clearDestination } = conditions;
  const selected = conditions.selectedPoint;
  // 開いている小窓（住所・施設で探すか、保存した地点から選ぶか）。閉じていれば null。
  const [opened, setOpened] = useState<"search" | "saved" | null>(null);
  // 一覧の⇆で道をつなげなかったか（地図で引いて失敗したときの知らせは、地図の上に出す）。
  const [reverseFailed, setReverseFailed] = useState(false);
  const searching = opened !== null;
  // 置き方の文（使い方の文が読む）。
  const howToPlace = t("route.pointList.howToPlaceSentence");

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

  // 行の共通の操作（名前のボタン・☆）に渡すもの。
  const rowOf = (target: PointTarget) => ({
    target,
    selected: isSelected(target),
    mark: markOf(target, "mark"),
    noSaved: savedPlaces.places.length === 0,
    onOpen: (kind: "search" | "saved", opener: HTMLElement | null) => openSearch(kind, target, opener),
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
    // 小窓を開いている間の地図のタップは、小窓を閉じるだけで選んだ地点を置かない（吹き出しの器が`modal`で開く）。
    <Popover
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
          const asked = isOrigin && originAsked;
          const dragStyle = {
            className:
              drag.dragging === index
                ? `z-10 bg-surface shadow-float`
                : drag.dragging !== null
                  ? "transition-transform"
                  : undefined,
            style: { translate: `0 ${drag.offsetOf(index)}px` },
          };
          const actions = (
            <>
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
            </>
          );
          const waypoint = target.role === "waypoint" && target.index !== null ? waypoints[target.index] : null;
          const road =
            waypoint !== null && isDrawnRoad(waypoint)
              ? roads.roads.find((placed) => placed.road.id === waypoint.id)
              : undefined;
          const row =
            road !== undefined ? (
              <RoadRow
                key={index}
                title={title}
                name={name ?? title}
                mark={markOf(target, "mark")}
                joins={road.joins}
                connecting={roads.connecting}
                onReverse={() => void roads.reverse(road.road.id).then((id) => setReverseFailed(id === null))}
                data-point-row
                {...dragStyle}
              >
                {actions}
              </RoadRow>
            ) : (
              <PointRow
                key={index}
                {...rowOf(target)}
                title={title}
                name={name}
                placeholder={isOrigin ? t("route.pointList.originPlaceholder") : ""}
                usage={t("route.pointList.rowUsage", { title, howToPlace })}
                ref={isOrigin ? originRowRef : undefined}
                tabIndex={asked ? -1 : undefined}
                data-point-row
                data-asked={asked}
                className={cn(asked && "border-warning! inset-ring inset-ring-warning", dragStyle.className)}
                style={dragStyle.style}
              >
                {actions}
              </PointRow>
            );
          return index === waypoints.length ? [row, addRow] : row;
        })}
        {loop && <LoopEndRow />}
      </List>
      {reverseFailed && roads.failure !== null && (
        <p role="alert" className="text-hint text-danger-text">
          {roads.failure}
        </p>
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
