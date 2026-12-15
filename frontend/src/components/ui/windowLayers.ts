"use client";

import { createContext, useContext, useEffect, useEffectEvent } from "react";

import { isInUsageGuide } from "@/components/ui/usageMarks";

// 窓の開け閉めの決まりを1か所で持つ。窓を作る所は器（吹き出し・地図の小窓・浮いた板・確認の窓・全面の窓）を選ぶだけで、
// 閉じ方を書かない。器はここの口に載る。
// - 浮く窓（吹き出し・地図の小窓）はアプリ全体で同時に1つ。新しく開くと、前の窓を閉じる。
// - 吹き出しの外を押した押しは、吹き出しを閉じるだけで、下の部品・地図へ届けない。
// - Esc は、自分で Esc を受けない器のうち、最後に開いた窓を閉じる。Radix の器は自分で受け、受けたら`preventDefault`する。
// - スマホの「戻る」は、全面の窓のうち最後に開いた窓を閉じる。

/** 浮く窓の中か（中の吹き出しは窓の一部として開き、浮く窓を取り合わない。中の(i)は窓の中に展開する）。 */
const InsideFloatingContext = createContext(false);
export const InsideFloatingProvider = InsideFloatingContext.Provider;
export function useInsideFloating(): boolean {
  return useContext(InsideFloatingContext);
}

interface FloatingWindow {
  close: () => void;
  /** 押した所が、この窓（中身と開いた部品）の中か。 */
  contains: (target: Node) => boolean;
  /** 外を押した押しを、閉じるだけで下へ届けないか（地図の小窓は、地図の別の物を押すと、その物を開く）。 */
  holdsOutsidePress: boolean;
}

let floating: FloatingWindow | null = null;
/** 押し始めに、吹き出しを開いていて、その外を押したか（押しの終わりの click・contextmenu を下へ届けない）。 */
let swallowPress = false;
let listening = false;

/** 器が自分の外枠に付ける印。dialog の役を持たない窓（浮いた板）も、この印でほかの窓に数える。 */
export const WINDOW_ATTRIBUTE = "data-window";

/** ほかの窓（確認の窓等の dialog・浮いた板・説明を見る状態）の中か。そこを押す操作は、開いている浮く窓の外の押しに数えない。 */
function inOtherWindow(target: Node): boolean {
  const element = target instanceof Element ? target : target.parentElement;
  return (
    element?.closest(`[role="dialog"], [role="alertdialog"], [${WINDOW_ATTRIBUTE}]`) != null || isInUsageGuide(element)
  );
}

function onPointerDown(event: PointerEvent) {
  const target = event.target;
  swallowPress =
    floating !== null &&
    floating.holdsOutsidePress &&
    target instanceof Node &&
    !floating.contains(target) &&
    !inOtherWindow(target);
}

/** 押し始めの印を下ろし、印があれば座の窓を閉じる。Radix の吹き出しは押しの終わりの click が document へ届いて閉じるので、
 * 届けない押しはここで閉じる。 */
function closeOnSwallowedPress(): boolean {
  const held = swallowPress;
  swallowPress = false;
  if (held) floating?.close();
  return held;
}

function onPressEnd(event: Event) {
  if (!closeOnSwallowedPress()) return;
  event.preventDefault();
  event.stopPropagation();
}

/**
 * 今の押しが、吹き出しの外を押して閉じるだけの押しか（そうなら吹き出しを閉じて印を下ろす）。DOM の click・contextmenu を経ずに
 * 受ける押し（タッチの長押しを時間で作る地図）が、閉じるだけの押しを下へ届けないために読む。
 */
export function takeOutsidePress(): boolean {
  return closeOnSwallowedPress();
}

function onKeyDown(event: KeyboardEvent) {
  // キーで押した部品（Enter・空白）の click は、押し始めの印に従わない。
  swallowPress = false;
  if (event.key !== "Escape" || event.defaultPrevented) return;
  const top = escapeStack.at(-1);
  if (top === undefined) return;
  event.preventDefault();
  top.close();
}

function listen() {
  if (listening) return;
  listening = true;
  // 捕捉の段で、下の部品（地図を含む）より先に受ける。
  window.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("click", onPressEnd, true);
  window.addEventListener("contextmenu", onPressEnd, true);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("popstate", onPopState);
}

/**
 * `open`の間、浮く窓としてアプリ全体の1つの座を取る。前に座っていた窓は閉じる。
 */
export function useFloatingWindow(
  open: boolean,
  shape: { close: () => void; contains: (target: Node) => boolean; holdsOutsidePress: boolean },
) {
  // 閉じる手続き・中かの判定は、開いている間に変わっても最新のもので呼ぶ。
  const close = useEffectEvent(() => shape.close());
  const contains = useEffectEvent((target: Node) => shape.contains(target));
  const { holdsOutsidePress } = shape;
  useEffect(() => {
    if (!open) return;
    listen();
    const mine: FloatingWindow = { close: () => close(), contains: (target) => contains(target), holdsOutsidePress };
    const previous = floating;
    floating = mine;
    previous?.close();
    return () => {
      if (floating === mine) floating = null;
    };
  }, [open, holdsOutsidePress]);
}

const escapeStack: { close: () => void }[] = [];

/** `open`の間、Esc で閉じる窓に積む（Radix の外の器が使う）。 */
export function useEscapeToClose(open: boolean, close: () => void) {
  const closeNow = useEffectEvent(() => close());
  useEffect(() => {
    if (!open) return;
    listen();
    const entry = { close: () => closeNow() };
    escapeStack.push(entry);
    return () => {
      const at = escapeStack.indexOf(entry);
      if (at !== -1) escapeStack.splice(at, 1);
    };
  }, [open]);
}

/** 全面の窓を開いている間に積む履歴の項目の印。 */
const BACK_MARK = "__closeOnBack";
const backStack: { close: () => void }[] = [];
/** 閉じて積んだ項目を戻している途中か。`history.back()`は後で popstate を起こすので、その間に開いた窓は、戻り切ってから積み直す
 * （先に積むと、戻りがその項目を消し、「戻る」で抜けたと読む）。 */
let goingBack = false;

function onMarkedEntry(): boolean {
  const state: unknown = window.history.state;
  return typeof state === "object" && state !== null && BACK_MARK in state;
}

function pushMarkedEntry() {
  if (!onMarkedEntry()) window.history.pushState({ [BACK_MARK]: true }, "");
}

function onPopState() {
  if (goingBack) {
    goingBack = false;
    if (backStack.length > 0) pushMarkedEntry();
    return;
  }
  if (onMarkedEntry() || backStack.length === 0) return;
  // 「戻る」で印の項目から抜けた。最後に開いた窓だけを閉じ、まだ窓が残れば印を積み直す。
  const top = backStack.pop();
  if (backStack.length > 0) pushMarkedEntry();
  top?.close();
}

/**
 * `open`の間、スマホの「戻る」で閉じる窓に積む。積んでいる窓がある間、履歴に印を付けた項目を URL を変えずに1つ積み、「戻る」で
 * その項目から抜けたら最後に開いた窓を閉じる。「戻る」以外で全部閉じたら、積んだ項目を戻して履歴に残さない。
 */
export function useCloseOnBack(open: boolean, close: () => void) {
  const closeNow = useEffectEvent(() => close());
  useEffect(() => {
    if (!open) return;
    listen();
    const entry = { close: () => closeNow() };
    backStack.push(entry);
    if (!goingBack) pushMarkedEntry();
    return () => {
      const at = backStack.indexOf(entry);
      if (at !== -1) backStack.splice(at, 1);
      if (backStack.length > 0) return;
      // 「戻る」で閉じたときは、印の項目はもう抜けている。
      if (goingBack || !onMarkedEntry()) return;
      goingBack = true;
      window.history.back();
    };
  }, [open]);
}
