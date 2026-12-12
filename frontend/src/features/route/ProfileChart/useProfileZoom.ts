import { useEffect, useRef, useState, type PointerEvent } from "react";

import type { RouteSegmentDetail, SelectedRouteSegment } from "@/types/route";

import { selectedPoint, useProfileScale, viewAround, type ProfileScale, type ProfileView } from "./profileScale";

/** 2本の指がこの割合（図の幅に対する）より近いと、広げる幅を決めない（指の位置の揺れで範囲が跳ぶ）。 */
const MIN_FINGER_SPAN_RATIO = 0.02;
/** ホイールの1px分で範囲の長さを何倍にするかの指数（`Math.exp(この値 × 動いた量)`倍）。 */
const WHEEL_ZOOM_RATE = 0.002;
/** 行単位で届くホイールの量を px へ直す比。 */
const WHEEL_LINE_PX = 16;

export type ProfileZoom = {
  scale: ProfileScale;
  /** 広げているか。 */
  zoomed: boolean;
  /** 見せる範囲を変える（nullで全体へ戻す）。 */
  setView: (view: ProfileView | null) => void;
  /** 図を並べた入れ物に付ける。2本指で広げ・縮め、Ctrl（⌘）を押しながらのホイールで広げ・縮め、横のホイールで送る。 */
  bindContainer: (element: HTMLElement | null) => void;
  pinchHandlers: {
    onPointerDown: (event: PointerEvent<HTMLElement>) => void;
    onPointerMove: (event: PointerEvent<HTMLElement>) => void;
    onPointerUp: (event: PointerEvent<HTMLElement>) => void;
    onPointerCancel: (event: PointerEvent<HTMLElement>) => void;
  };
};

/** 道のりのグラフの横軸を広げる状態と操作。区間の並び`segments`が変われば全体へ戻し、選んだ地点が見せている範囲の外へ出れば、
 * 長さを変えずにその地点を真ん中へ送る（地図で押した区間・キーボードで動かした地点を図の中に見せる）。 */
export function useProfileZoom(
  segments: readonly RouteSegmentDetail[],
  scaleKm: number,
  selected: SelectedRouteSegment | null,
): ProfileZoom {
  const [zoom, setZoom] = useState<{ segments: readonly RouteSegmentDetail[]; view: ProfileView } | null>(null);
  const view = zoom !== null && zoom.segments === segments ? zoom.view : null;
  const setView = (next: ProfileView | null) => setZoom(next === null ? null : { segments, view: next });
  const scale = useProfileScale(segments, scaleKm, view);
  const { widthKm } = scale;
  const shown = scale.view;
  const span = shown.endKm - shown.startKm;

  const focusKm = selectedPoint(scale.columns, selected)?.km ?? null;
  const [lastFocusKm, setLastFocusKm] = useState(focusKm);
  if (focusKm !== lastFocusKm) {
    setLastFocusKm(focusKm);
    if (view !== null && focusKm !== null && (focusKm < shown.startKm || focusKm > shown.endKm))
      setView(viewAround(focusKm, 0.5, span, widthKm));
  }

  // 図の上の指（つかんだ距離と、今の横の位置）。2本そろった間だけ、つかんだ距離を指の下に保つよう範囲を決める。
  const fingers = useRef(new Map<number, { km: number; x: number }>());
  const ratioIn = (element: HTMLElement, clientX: number) => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 ? (clientX - rect.left) / rect.width : 0;
  };
  // 指が増えた・減った時に、どの指も今の範囲で指の下にある距離をつかみ直す。
  const regrip = (element: HTMLElement) => {
    for (const finger of fingers.current.values()) finger.km = shown.startKm + ratioIn(element, finger.x) * span;
  };
  const pinchHandlers: ProfileZoom["pinchHandlers"] = {
    onPointerDown: (event) => {
      // 道のりの図の上で始めた指だけを数える。図は触れた指を捕まえるので、離すまでの出来事がこの入れ物へ上がってくる。
      if (
        event.pointerType !== "touch" ||
        !(event.target instanceof Element) ||
        event.target.closest("svg[data-pickable]") === null
      )
        return;
      fingers.current.set(event.pointerId, { km: 0, x: event.clientX });
      regrip(event.currentTarget);
    },
    onPointerMove: (event) => {
      const finger = fingers.current.get(event.pointerId);
      if (finger === undefined) return;
      finger.x = event.clientX;
      if (fingers.current.size !== 2) return;
      const [a, b] = [...fingers.current.values()].sort((left, right) => left.x - right.x);
      const ratioA = ratioIn(event.currentTarget, a.x);
      const ratioB = ratioIn(event.currentTarget, b.x);
      if (ratioB - ratioA < MIN_FINGER_SPAN_RATIO || b.km <= a.km) return;
      setView(viewAround((a.km + b.km) / 2, (ratioA + ratioB) / 2, (b.km - a.km) / (ratioB - ratioA), widthKm));
    },
    onPointerUp: (event) => releaseFinger(event),
    onPointerCancel: (event) => releaseFinger(event),
  };
  function releaseFinger(event: PointerEvent<HTMLElement>) {
    if (fingers.current.delete(event.pointerId)) regrip(event.currentTarget);
  }

  // ホイールはブラウザが既定の動き（ページの拡大・スクロール）を止められるよう受動でない受け手で受けるので、React の受け手でなく
  // グラフの要素の出来事を直に聞き、今の範囲は描画ごとに書き写した値を読む。
  const latest = useRef({ shown, span, widthKm, setView });
  useEffect(() => {
    latest.current = { shown, span, widthKm, setView };
  });
  const [container, setContainer] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (container === null) return;
    const onWheel = (event: WheelEvent) => {
      const { shown, span, widthKm, setView } = latest.current;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      const toPx = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? WHEEL_LINE_PX : 1;
      if (event.ctrlKey || event.metaKey) {
        // Ctrl を押したホイールと、タッチパッドのつまむ操作（ブラウザが Ctrl つきのホイールとして送る）。
        event.preventDefault();
        const ratio = (event.clientX - rect.left) / rect.width;
        const nextSpan = span * Math.exp(event.deltaY * toPx * WHEEL_ZOOM_RATE);
        setView(viewAround(shown.startKm + ratio * span, ratio, nextSpan, widthKm));
      } else if (span < widthKm && Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
        // 縦のホイールは板・パネルのスクロールに残し、横のホイールだけを広げた範囲の送りに使う。
        event.preventDefault();
        setView(viewAround(shown.startKm + ((event.deltaX * toPx) / rect.width) * span, 0, span, widthKm));
      }
    };
    container.addEventListener("wheel", onWheel, { passive: false });
    return () => container.removeEventListener("wheel", onWheel);
  }, [container]);

  return { scale, zoomed: view !== null, setView, bindContainer: setContainer, pinchHandlers };
}
