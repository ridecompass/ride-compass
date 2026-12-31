"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { SECOND_MS } from "@/lib/duration";

/** 走り始めた1本の実行。`settle`は終わったときに呼び、まだ今の実行なら口を閉じてtrueを返す（やめた・押し直した後ならfalse）。 */
interface Run {
  startedAt: number;
  signal: AbortSignal;
  settle: () => boolean;
}

/**
 * やめられる実行1本の口と、走っている間の経過秒。走り始めると前の実行はやめる。`since`は走り始めた時刻
 * （`Run`の`startedAt`。走っていなければnull）で、走っているかは持ち主の状態が決める。経過秒は問い合わせの応答に依らず、
 * 画面の時計で1秒ごとに数える（docs/modules/frontend/route-settings-and-results.md「生成を待つ時間・投げる回数の根拠」）。
 */
export function useCancellableRun(since: number | null) {
  const current = useRef<AbortController | null>(null);
  const [now, setNow] = useState(() => performance.now());
  const ticking = since !== null;
  useEffect(() => {
    if (!ticking) return;
    const timer = window.setInterval(() => setNow(performance.now()), SECOND_MS);
    return () => window.clearInterval(timer);
  }, [ticking]);

  const start = useCallback((): Run => {
    current.current?.abort();
    const abort = new AbortController();
    current.current = abort;
    const startedAt = performance.now();
    setNow(startedAt);
    return {
      startedAt,
      signal: abort.signal,
      settle: () => {
        if (current.current !== abort) return false;
        current.current = null;
        return true;
      },
    };
  }, []);

  /** 走っている実行をやめる（走っていなければfalse）。返るのは待たない。 */
  const stop = useCallback(() => {
    const abort = current.current;
    if (abort === null) return false;
    current.current = null;
    abort.abort();
    return true;
  }, []);

  return {
    start,
    stop,
    /** 走り始めてからの経過秒（走っていなければundefined）。 */
    seconds: since === null ? undefined : String(Math.round((now - since) / SECOND_MS)),
  };
}
