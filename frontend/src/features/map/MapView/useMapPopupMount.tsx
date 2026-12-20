"use client";

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import * as maplibregl from "maplibre-gl";
import type { Map as MapLibreMap } from "maplibre-gl";

import { POPUP_HANDLE_ATTRIBUTE, type PopupMapMark } from "@/components/MapPopup/MapPopupParts";
import { cameraPadding, visiblePadding } from "@/lib/routeFit";
import { visibleScreenBox } from "@/features/map/MapView/mapCamera";
import MapPopupContent, { type MapPopupContentProps } from "@/features/map/MapView/MapPopupContent";
import { popupBesideLine, popupInsideVisible, type ScreenBox } from "@/features/map/MapView/popupPlacement";
import { INSPECTED_POINT_EXTENT_PX } from "@/features/map/scene/groups/roadLines";
import {
  POPUP_MAP_MARK_EXTENT_PX,
  POPUP_MAP_MARK_RADIUS_PX,
  POPUP_MAP_MARK_REACH_PX,
} from "@/features/map/MapView/usePopupMapMarks";
import type { MapPopup, MapPopupControls, PopupTarget, Shape } from "@/features/map/MapView/useMapPopups";
import type { SelectedRouteSegment } from "@/types/route";
import { FloatingWindowBody, useEscapeToClose, useFloatingWindow } from "@/components/ui/windowLayers";

/** 押した物と小窓の間を空ける幅（px）。 */
const POPUP_GAP_PX = 8;

/** 小窓と指す所の間（px）。地点・点の小窓は指す所に丸い印を描くので、印の分だけ離す。 */
function popupGapOf(popup: MapPopup): number {
  return popup.kind === "spot" || popup.kind === "point" ? POPUP_GAP_PX + INSPECTED_POINT_EXTENT_PX : POPUP_GAP_PX;
}

/** 小窓と地図の左右の枠の間に空ける幅（px）。 */
const POPUP_EDGE_PX = 12;

/** 小窓の幅の上限（Popup の`maxWidth`。`%`は地図の幅）。中身に合わせて広がり、地図の幅を超えるときだけ折り返す。 */
const POPUP_MAX_WIDTH = `calc(100% - ${POPUP_EDGE_PX * 2}px)`;

/**
 * ずらした小窓が、地図の枠の中で下の板より上に残す、左右どちらかの端からの幅と上からの高さ（px）。幅は上の帯の右端の操作（「この地点を地図の中心に表示」と×。
 * `components/MapPopup/MapPopupParts.tsx: PopupHeader`）より広く、高さは上の帯の高さより高く残し、つまんで戻せる所が見えているようにする。
 */
const DRAGGED_POPUP_KEEP = { width: 224, height: 48 };

/** ずらした小窓を押し込める所: 地図の枠のうち、下の板（下の辺に沿って半分以上を覆う部品）より上。 */
function draggedArea(canvas: HTMLElement): ScreenBox {
  return { left: 0, top: 0, right: canvas.clientWidth, bottom: canvas.clientHeight - cameraPadding(canvas).bottom };
}

/** 押した所を指さない（ずらした・押し込めた）小窓に付ける印。矢印を隠す（`app/globals.css`）。 */
const FREE_POPUP_CLASS = "map-popup-free";

type MapPopupMountOptions = Omit<MapPopupContentProps, "popup" | "shape"> & {
  shown: MapPopup | null;
  controls: MapPopupControls;
  /** 選んでいる区間の形。形が引けなければnull。 */
  segmentPath: Shape | null;
  /** 地図で押して選び、まだ小窓を置いていない区間。区間の小窓を置いて入るかを決めたら、ここがnullにする。 */
  tappedSegment: RefObject<SelectedRouteSegment | null>;
  /** 区間・道の小窓が線の上にも下にも入らないとき（と、規制のタブで出た番号の印が見えない・入らないとき）、形の下に小窓の高さを空けて地図を動かす。 */
  onMakeRoom: (shape: Shape, reserveBelowPx: number) => void;
  /** 走行中に地図への触れを受け付けないロックの間か。小窓の中（×・つまみ・寄せるボタン）も押せない。 */
  locked: boolean;
  /** 規制のタブが地図に出している番号の印（タブを出していなければnull、出していて印が無ければ空）。区間・道の小窓は、印も線と一緒に避け、
   * タブを開いて印が出たときは印も見える所へ寄せる。 */
  mapMarks: readonly PopupMapMark[] | null;
};

function targetOf(popup: MapPopup, segmentPath: Shape | null): PopupTarget {
  return popup.kind === "segment"
    ? { lngLat: [popup.segment.longitude, popup.segment.latitude], shape: segmentPath }
    : { lngLat: popup.lngLat, shape: popup.shape };
}

/** 小窓を地図へ載せ、中身をportalで描く。返した要素を地図の部品の中に置く。 */
export function useMapPopupMount(
  mapRef: RefObject<MapLibreMap | null>,
  {
    shown,
    controls,
    segmentDetail,
    segmentPath,
    roadSection,
    spotArea,
    travelledKm,
    onBackToSegment,
    onFocus,
    onSpotPlace,
    spotState,
    placing,
    tappedSegment,
    onMakeRoom,
    locked,
    mapMarks,
    onMapMarks,
  }: MapPopupMountOptions,
): ReactNode {
  const onMap = shown !== null && (shown.kind !== "segment" || segmentDetail !== null) ? shown : null;
  // 区間の小窓は、選び直す（グラフをなぞる）たびに作り直さず、同じ器を指す地点だけ動かす。ほかの中身は入れ替えるたびに器を作り直す
  // （前の中身の部品の状態を、新しい中身へ持ち越さない）。
  const mountKey: MapPopup | "segment" | null = onMap === null ? null : onMap.kind === "segment" ? "segment" : onMap;
  const [mount, setMount] = useState<{ key: MapPopup | "segment"; container: HTMLDivElement } | null>(null);
  /** 地図に載せた小窓の要素（MapLibre の×を含む）。ロックの間は中を押せなくする。 */
  const popupElement = useRef<HTMLElement | null>(null);
  const lockedNow = useRef(locked);
  // 地図の小窓は浮く窓の1つ（ほかの吹き出しを開くと閉じ、開くと吹き出しを閉じる）。地図の別の物を押したときは、その物を開く
  // （押した意味は`mapTaps.ts`が決める）ので、外の押しは止めない。座は押して開いたときに取り、中身を読み込む間も持つ（読み込み
  // 終えたときに、間に開いた吹き出しを閉じない）。ロックの間は、吹き出しを開いても閉じない（地図を押して開き直せず、鍵のボタンには
  // 雨粒も当たる）。
  useFloatingWindow(shown !== null, () => {
    if (!lockedNow.current) controls.close();
  });
  // 中身を替えたときも、新しく開いた窓として Esc の順の最後へ積み直す。ロックの間は Esc でも閉じない。
  useEscapeToClose(onMap !== null && !locked, controls.close, mountKey);
  useEffect(() => {
    lockedNow.current = locked;
    if (popupElement.current !== null) popupElement.current.inert = locked;
  }, [locked]);
  // 器を作ったあとに変わる値（区間の選び・区間の形）は、置き直すときに読む。
  const latest = useRef({ onMap, segmentPath, onMakeRoom, mapMarks });
  const placeRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    latest.current = { onMap, segmentPath, onMakeRoom, mapMarks };
    placeRef.current?.();
  }, [onMap, segmentPath, onMakeRoom, mapMarks]);

  useEffect(() => {
    const map = mapRef.current;
    const first = latest.current.onMap;
    if (!map || mountKey === null || first === null) return;
    const container = document.createElement("div");
    const { lngLat: firstLngLat } = targetOf(first, latest.current.segmentPath);
    // 地図を押して閉じるのは押した手続き（`mapTaps.ts`）が決めるので、MapLibreには閉じさせない。地図の上に重ねた部品の下には、
    // 標準の`padding`で入れない。
    const popup = new maplibregl.Popup({
      closeButton: true,
      closeOnClick: false,
      maxWidth: POPUP_MAX_WIDTH,
      padding: visiblePadding(map.getCanvas()),
      offset: popupGapOf(first),
    })
      .setLngLat(firstLngLat)
      .setDOMContent(container)
      .addTo(map);
    const shownMap = map;
    const element = popup.getElement();
    element.inert = lockedNow.current;
    popupElement.current = element;
    setMount({ key: mountKey, container });
    // 上の帯をつまんでずらした小窓の、指す地点から見た左上のずれ（px）。ずらすまではnull。
    let moved: [number, number] | null = null;
    // 道の小窓で、開いた直後の入る所を作ったか（区間の小窓は、地図で押した区間かで決める）。
    let openedRoomAsked = false;
    // 入る所を決めた時点の印。規制のタブを開いて印が出たとき（nullから配列へ）に1回だけ、印へ寄せる（開いたままグラフでなぞって印が
    // 替わるたびには寄せない）。
    let marksSeen = latest.current.mapMarks;
    // 規制のタブを開いたまま地図で押した区間。押した直後の置き直しでは、印はまだ前の区間のもの（タブは区間の小窓の中で印を頼み直す）
    // なので、その区間の印が届いてから入る所を決める。
    let awaitingMarksOf: SelectedRouteSegment | null = null;

    /** 小窓の、地図の上の矩形（px）。 */
    function popupBox(): ScreenBox {
      const box = element.getBoundingClientRect();
      const canvas = shownMap.getCanvas().getBoundingClientRect();
      return {
        left: box.left - canvas.left,
        top: box.top - canvas.top,
        right: box.right - canvas.left,
        bottom: box.bottom - canvas.top,
      };
    }

    /** 小窓の左上を、指す地点からのずれで置く。押した所を指さなくなるので、矢印を出さない。 */
    function placeFree(offset: [number, number]) {
      popup.options.anchor = "top-left";
      popup.addClassName(FREE_POPUP_CLASS);
      popup.setOffset(offset);
    }

    /** 区間・道の小窓が避ける線（区間の形・押した道の形と、規制のタブの印の点）。点・地点の小窓はnull。 */
    function lineOf(current: MapPopup): { shape: Shape; marks: readonly PopupMapMark[]; line: Shape } | null {
      const shape =
        current.kind === "segment" ? latest.current.segmentPath : current.kind === "road" ? current.shape : null;
      if (shape === null || shape.length === 0) return null;
      const marks = latest.current.mapMarks ?? [];
      const line: Shape = [
        ...shape,
        ...marks.map(({ longitude, latitude }): [number, number] => [longitude, latitude]),
      ];
      return { shape, marks, line };
    }

    /**
     * 区間・道の小窓を、線にも番号の印にも重ねない付け方（付ける点と向きと離す幅）を決め、要れば入る所を作るよう地図を動かす
     * （動き終えると置き直す）。付ける点は、見えている所の横の内側の点から、一番下か一番上を選ぶ（横の外の点に付けると、押し込めで押した所
     * から離れる）。線と印の下か上に入らなければ付け方はnull。地図を動かすのは、開いた直後（区間は地図で押した直後）の最初の置き直しで
     * 入らないときと、規制のタブを開いて印が出て、入らないか印が見えないとき（ずらした小窓は印が見えないときだけ）。押したあとに利用者が
     * 動かした地図は、ほかには戻さない。
     */
    function besideLine(
      current: MapPopup,
      tapped: [number, number],
      visible: ScreenBox,
    ): { lngLat: [number, number]; anchor: "top" | "bottom"; gap: number } | null {
      const of = lineOf(current);
      if (of === null) return null;
      const { shape, marks, line } = of;
      const points = line.map((point) => shownMap.project(point));
      // 中身を描く前（器を作った直後）の高さでは、入るかを決めない。
      const drawn = container.firstChild !== null;
      const justOpened =
        drawn && (current.kind === "segment" ? current.segment === tappedSegment.current : !openedRoomAsked);
      if (justOpened) {
        if (current.kind === "segment") tappedSegment.current = null;
        else openedRoomAsked = true;
      }
      const shownMarks = latest.current.mapMarks;
      const tabOpened = drawn && shownMarks !== null && marksSeen === null;
      const tappedMarksArrived =
        drawn &&
        awaitingMarksOf !== null &&
        current.kind === "segment" &&
        current.segment === awaitingMarksOf &&
        shownMarks !== marksSeen;
      if (tappedMarksArrived) awaitingMarksOf = null;
      // タブを開いたまま押した区間の印は、まだ届いていない。
      const awaiting = justOpened && current.kind === "segment" && shownMarks !== null;
      if (awaiting) awaitingMarksOf = current.segment;
      if (drawn) marksSeen = shownMarks;
      const marksArrived = (tabOpened || tappedMarksArrived) && marks.length > 0;
      const markHidden =
        marksArrived &&
        points
          .slice(shape.length)
          .some(({ x, y }) => x < visible.left || x > visible.right || y < visible.top || y > visible.bottom);
      if (moved !== null) {
        if (markHidden) latest.current.onMakeRoom(line, 0);
        return null;
      }
      // 下へ出す形（矢印が縦に出る）にしてから測る。ずらした形・左右へ出した形のままでは、矢印の分だけ低く測る。
      popup.removeClassName(FREE_POPUP_CLASS);
      popup.options.anchor = "top";
      popup.setOffset(POPUP_GAP_PX);
      popup.setLngLat(tapped);
      const height = element.getBoundingClientRect().height;
      // 印があれば、どの点に付いても向きの絵に重ねないよう、絵の届く分だけ離す。
      const gap = POPUP_GAP_PX + (marks.length > 0 ? POPUP_MAP_MARK_REACH_PX : 0);
      const across = points.flatMap((point, index) =>
        point.x >= visible.left && point.x <= visible.right ? [{ point, index }] : [],
      );
      const found = popupBesideLine(
        across.map(({ point }) => point),
        height,
        visible,
        gap,
      );
      const beside = found === null ? null : { index: across[found.index].index, anchor: found.anchor };
      // 小窓が見えている所より高ければ、地図を動かしても入らない。
      const reserve = height + gap * 2;
      const wantsRoom =
        (justOpened && !awaiting && beside === null) || (marksArrived && (beside === null || markHidden));
      if (wantsRoom && visible.bottom - visible.top > reserve) latest.current.onMakeRoom(line, reserve);
      return beside === null ? null : { lngLat: line[beside.index], anchor: beside.anchor, gap };
    }

    // 小窓は押した所を指し、ずらすまでは向き（上下左右）をMapLibreが地図の枠に収まる側から選ぶ。区間・道の小窓は、線と番号の印に重ねない
    // よう、線と印の一番下か一番上の点を指し、その外側へ出す（MapLibreの小窓は点を指すだけで、線を避けない）。ずらした後は、押した所からのずれを
    // 保つ（地図を動かすと一緒に動く）。ずらす前は、見えている所からはみ出す分を内側へ押し込める——MapLibreは向きを選ぶだけで中へは
    // ずらさないので、上にも下にも収まらない背の高い小窓や、端の近くで開いた小窓が画面の外へ出る。ずらした後は、上の帯の一部が
    // 地図の枠の中で下の板より上に残る分だけ押し込め、上の段・右の列の操作には重ねてよい——全体を押し込めると、地図の幅いっぱいの
    // 小窓は横へずらせず、重ねた部品を避けると利用者が見たい所へ置けない。
    function place() {
      const current = latest.current.onMap;
      if (current === null) return;
      let { lngLat } = targetOf(current, latest.current.segmentPath);
      // 地図の上に重ねた部品（板等）は開いた後に大きさが変わるので、置き直すたびに測り直す。
      const padding = visiblePadding(shownMap.getCanvas());
      popup.options.padding = padding;
      const visible = visibleScreenBox(shownMap, padding);
      const beside = besideLine(current, lngLat, visible);
      if (moved === null) {
        popup.options.anchor = beside?.anchor;
        if (beside !== null) lngLat = beside.lngLat;
        popup.removeClassName(FREE_POPUP_CLASS);
        popup.setOffset(beside?.gap ?? popupGapOf(current) + (markedAt(lngLat) ? POPUP_MAP_MARK_EXTENT_PX : 0));
      } else placeFree(moved);
      popup.setLngLat(lngLat);
      const box = popupBox();
      const canvas = shownMap.getCanvas();
      const frame = { left: POPUP_EDGE_PX, right: canvas.clientWidth - POPUP_EDGE_PX };
      const inside =
        moved === null
          ? popupInsideVisible(box, visible, frame)
          : popupInsideVisible(box, draggedArea(canvas), frame, DRAGGED_POPUP_KEEP);
      if (inside === null || (inside.left === box.left && inside.top === box.top)) return;
      const at = shownMap.project(lngLat);
      placeFree([inside.left - at.x, inside.top - at.y]);
    }
    /** 地点`at`に番号の印があるか（画面で印の丸に重なるか）。 */
    function markedAt(at: [number, number]): boolean {
      const point = shownMap.project(at);
      return (latest.current.mapMarks ?? []).some(({ longitude, latitude }) => {
        const mark = shownMap.project([longitude, latitude]);
        return Math.hypot(mark.x - point.x, mark.y - point.y) <= POPUP_MAP_MARK_RADIUS_PX;
      });
    }
    placeRef.current = place;
    place();

    /** 今の小窓の左上の、押した所からのずれ（区間の小窓はずらすまで区間の端を指すので、指す地点ではなく押した所から測る）。 */
    function currentOffset(): [number, number] {
      const current = latest.current.onMap;
      const at = shownMap.project(
        current === null ? popup.getLngLat() : targetOf(current, latest.current.segmentPath).lngLat,
      );
      const box = popupBox();
      return [box.left - at.x, box.top - at.y];
    }
    // 上の帯（ボタン・リンクを除く）を押したまま動かすと、小窓が指に付いて動く。離した所を、押し込めた後の見えている位置で保つ。
    let drag: { pointerId: number; x: number; y: number; from: [number, number] } | null = null;
    function startDrag(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Element) || target.closest(`[${POPUP_HANDLE_ATTRIBUTE}]`) === null) return;
      if (target.closest("button, a") !== null) return;
      drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, from: currentOffset() };
      element.setPointerCapture(event.pointerId);
    }
    function moveDrag(event: PointerEvent) {
      if (drag?.pointerId !== event.pointerId) return;
      moved = [drag.from[0] + event.clientX - drag.x, drag.from[1] + event.clientY - drag.y];
      place();
    }
    function endDrag(event: PointerEvent) {
      if (drag?.pointerId !== event.pointerId) return;
      drag = null;
      moved = currentOffset();
    }
    element.addEventListener("pointerdown", startDrag);
    element.addEventListener("pointermove", moveDrag);
    element.addEventListener("pointerup", endDrag);
    element.addEventListener("pointercancel", endDrag);

    // 中身が伸び縮みしたら（評価を取る・畳みを開く）、置き直す。MapLibreは地図が動いたときにしか向きを決め直さないので、
    // 開いた後に伸びた中身が画面の外へはみ出す。置き直すのは中身の大きさが変わったときだけ（向きが変わると枠の組み方が動き、
    // 同じ大きさの通知が来る）。地図が動き終えたときも置き直す。
    let observed = "";
    const resize =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(([entry]) => {
            const size = `${Math.round(entry.contentRect.width)}x${Math.round(entry.contentRect.height)}`;
            if (size === observed) return;
            observed = size;
            place();
          });
    resize?.observe(container);
    map.on("moveend", place);
    popup.on("close", controls.close);
    return () => {
      element.removeEventListener("pointerdown", startDrag);
      element.removeEventListener("pointermove", moveDrag);
      element.removeEventListener("pointerup", endDrag);
      element.removeEventListener("pointercancel", endDrag);
      resize?.disconnect();
      map.off("moveend", place);
      popup.off("close", controls.close);
      popup.remove();
      placeRef.current = null;
      popupElement.current = null;
      setMount(null);
    };
  }, [mapRef, mountKey, controls, tappedSegment]);

  if (onMap === null || mount?.key !== mountKey) return null;
  return createPortal(
    <FloatingWindowBody>
      <MapPopupContent
        popup={onMap}
        shape={targetOf(onMap, segmentPath).shape}
        segmentDetail={segmentDetail}
        roadSection={roadSection}
        spotArea={spotArea}
        travelledKm={travelledKm}
        onBackToSegment={onBackToSegment}
        onFocus={onFocus}
        onSpotPlace={onSpotPlace}
        spotState={spotState}
        placing={placing}
        onMapMarks={onMapMarks}
      />
    </FloatingWindowBody>,
    mount.container,
  );
}
