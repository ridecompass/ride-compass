"use client";

import { useTranslations } from "next-intl";
import { useCallback, useState } from "react";

import { debugLog } from "@/lib/debugLog";
import { errorMessage } from "@/lib/apiError";
import { SequelLostError, searchMoreRoutes, type MoreRoutes } from "@/features/route/routeApi";
import { useCancellableRun } from "@/features/route/useCancellableRun";
import type { GenerationNotice } from "@/features/route/useRouteGeneration";

/** 並んだ候補の続きを探す「＋ 追加」の状態。`sequel`は続ける生成のジョブ。実行中は押した時刻（`performance.now()`）を持つ。 */
type More =
  | { status: "none" }
  | { status: "ready"; sequel: string }
  | { status: "running"; sequel: string; startedAt: number }
  | { status: "exhausted" };
const NO_MORE: More = { status: "none" };

export interface MoreRoutesInputs {
  /** 「＋ 追加」を押して、続きを探し始めた。 */
  onStart: () => void;
  /** 「＋ 追加」で、新しい候補が見つかったか、並んだ候補が軽くなった。 */
  onFound: (found: MoreRoutes) => void;
  /** 「＋ 追加」の結果の案内（探し尽くした・失敗した）。 */
  onNotice: (notice: GenerationNotice) => void;
}

/** 並んだ候補の続きを探す「＋ 追加」: 続けられる生成のジョブを受け取り、続きを探す・やめる・経過秒を持つ。 */
export function useMoreRoutes({ onStart, onFound, onNotice }: MoreRoutesInputs) {
  const t = useTranslations();
  const [more, setMore] = useState<More>(NO_MORE);
  const run = useCancellableRun(more.status === "running" ? more.startedAt : null);
  const { stop: stopRun } = run;

  /** 探している続きをやめ、「＋ 追加」を押せる形へ戻す（探していなければ何もしない）。続きの投稿が返るのは待たない。 */
  const stop = useCallback(() => {
    if (!stopRun()) return;
    setMore((current) => (current.status === "running" ? { status: "ready", sequel: current.sequel } : current));
  }, [stopRun]);

  /** 続けられる生成のジョブに替える（続けられなければnull）。探している続きはやめる。 */
  const offer = useCallback(
    (sequel: string | null) => {
      stopRun();
      setMore(sequel === null ? NO_MORE : { status: "ready", sequel });
    },
    [stopRun],
  );

  /** 並んだ候補の続きを探し、見つかった候補と軽くなった候補を`onFound`で渡す。探し尽くした・続きの材料が消えたか使えなくなったなら、もう押せない形にして知らせる。
   * 新しい候補が無くても続けて探せる（時間切れ・混み）か、探す途中で失敗したなら、知らせて押せるまま残す。 */
  async function search() {
    if (more.status !== "ready") return;
    const { sequel } = more;
    const { startedAt, signal, settle } = run.start();
    setMore({ status: "running", sequel, startedAt });
    onStart();
    let next: More = { status: "ready", sequel };
    let notice: GenerationNotice | null = null;
    try {
      const found = await searchMoreRoutes(sequel, undefined, signal);
      const { sequel: following, noCandidatesReason } = found;
      if (found.routes.length > 0 || found.renewed.length > 0) onFound(found);
      else if (following === null) notice = { kind: "empty", message: t("route.generation.moreExhausted"), more: true };
      else notice = { kind: "failed", message: noCandidatesReason ?? t("route.generation.unknownError"), more: true };
      next = following !== null ? { status: "ready", sequel: following } : { status: "exhausted" };
    } catch (error) {
      if (signal.aborted) return;
      const message = errorMessage(error, t("route.generation.unknownError"));
      notice = { kind: "failed", message, more: true };
      if (error instanceof SequelLostError) next = { status: "exhausted" };
      debugLog("api:route", "ルートの続きの検索で例外", { error: message }, "error");
    } finally {
      if (settle()) {
        setMore(next);
        if (notice !== null) onNotice(notice);
      }
    }
  }

  return {
    stop,
    offer,
    /** 「＋ 追加」（続けて探せない生成の結果ならnull）。`state`は押せる・探している・もう見つからない。 */
    more:
      more.status === "none"
        ? null
        : {
            state: more.status,
            /** 探し始めてからの経過秒の短い文言（探していなければundefined）。 */
            elapsedLabel:
              run.seconds === undefined ? undefined : t("route.generation.elapsed", { seconds: run.seconds }),
            search: () => void search(),
            cancel: stop,
          },
  };
}
