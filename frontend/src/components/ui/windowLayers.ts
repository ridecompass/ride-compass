"use client";

import { createContext, createElement, useEffect, useEffectEvent, useState, type ReactNode } from "react";

// 窓の開け閉めの決まりを1か所で持つ。窓を作る所は器（吹き出し・地図の小窓・浮いた板・確認の窓・全面の窓）を選ぶだけで、
// 閉じ方を書かない。器はここの口に載る。
// - 浮く窓（吹き出し・地図の小窓）はアプリ全体で同時に1つ。新しく開くと、前の窓を閉じる。
// - Esc は、自分で Esc を受けない器のうち、最後に開いた窓を閉じる。Radix の器は自分で受け、受けたら`preventDefault`する。
// - スマホの「戻る」は、全面の窓と確認の窓のうち最後に開いた窓を閉じる。

/** 浮く窓の中か（中の吹き出しは窓の一部として開き、浮く窓を取り合わない）と、中の(i)の説明を開く置き場。 */
export const InsideFloating = createContext<{ notes: HTMLElement | null } | null>(null);

/** 浮く窓の中身を包む。中の(i)の説明は、中身の後ろの置き場に開く（(i)の行の中に開くと、折り返さない行を押し縮める）。 */
export function FloatingWindowBody({ children }: { children: ReactNode }) {
  const [notes, setNotes] = useState<HTMLElement | null>(null);
  return createElement(
    InsideFloating,
    { value: { notes } },
    children,
    createElement("div", { ref: setNotes, className: "empty:hidden" }),
  );
}

/** 開いている浮く窓を閉じる手続き。ふつうは1つで、閉じる求めに応じない窓（ロックの間の地図の小窓）だけが残る。 */
const floating: (() => void)[] = [];
let listening = false;

function onKeyDown(event: KeyboardEvent) {
  // 変換中の Esc は、変換を取り消す操作で、窓を閉じない（Safari は変換を終えてから keydown を出し、変換中の印の代わりに 229 を付ける）。
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  const top = escapeStack.at(-1);
  if (top === undefined) return;
  event.preventDefault();
  top.close();
}

function listen() {
  if (listening) return;
  listening = true;
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("popstate", onPopState);
}

/**
 * `open`の間、浮く窓として開く。開いているほかの浮く窓は閉じる（応じずに残った窓も、次に浮く窓が開くときにまた閉じる）。
 */
export function useFloatingWindow(open: boolean, close: () => void) {
  // 閉じる手続きは、開いている間に変わっても最新のもので呼ぶ。
  const closeNow = useEffectEvent(() => close());
  useEffect(() => {
    if (!open) return;
    const mine = () => closeNow();
    for (const other of [...floating]) other();
    floating.push(mine);
    return () => {
      const at = floating.indexOf(mine);
      if (at !== -1) floating.splice(at, 1);
    };
  }, [open]);
}

const escapeStack: { close: () => void }[] = [];

/** `open`の間、Esc で閉じる窓に積む（Radix の外の器が使う）。`opened`が変わると、新しく開いた窓として積み直す。
 * Radix の Dialog に載せると、外の押しで閉じる・フォーカスを中へ移す標準を器ごとに打ち消す指定が要るので、Esc だけをここで持つ。 */
export function useEscapeToClose(open: boolean, close: () => void, opened?: unknown) {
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
  }, [open, opened]);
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

/** 今いる項目を、この文書が積んだか。読み込み直す前の文書が積んだ印は残るが、そこから戻ると文書をまたいでページを読み込み直す。 */
let pushedHere = false;

function onOwnEntry(): boolean {
  return pushedHere && onMarkedEntry();
}

function pushMarkedEntry() {
  if (onOwnEntry()) return;
  // 読み込み直す前の印が残っていれば外してから積む（残すと、そこへ戻った「戻る」を、窓を閉じる操作と読めない）。
  if (onMarkedEntry()) window.history.replaceState(null, "");
  window.history.pushState({ [BACK_MARK]: true }, "");
  pushedHere = true;
}

function onPopState() {
  if (!onMarkedEntry()) pushedHere = false;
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
 * Radix にも Next.js にも、「戻る」で窓を閉じる標準が無いので、ここで持つ。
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
      if (goingBack || !onOwnEntry()) return;
      goingBack = true;
      window.history.back();
    };
  }, [open]);
}
