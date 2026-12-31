"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";

import { debugLog } from "@/lib/debugLog";
import { translate } from "@/i18n/config";
import { errorMessage } from "@/lib/apiError";
import { SECOND_MS } from "@/lib/duration";
import { buildGenerateRequest, changedConditions, type GenerationInput } from "@/features/route/generationRequest";
import {
  SequelLostError,
  generateRoutes,
  searchMoreRoutes,
  type GenerationProgress,
  type MoreRoutes,
} from "@/features/route/routeApi";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import type { Coordinates, GenerationConditions, RouteCandidate } from "@/types/route";

/** 押した「生成」か「＋ 追加」の直近の結果。失敗は前の候補を残したまま出すため、候補0件の理由と分けて持つ。`more`は「＋ 追加」の結果。 */
export type GenerationNotice = { kind: "failed" | "empty"; message: string; more?: true };

/** ルート生成の進み方。同時に成り立つのは1つだけ。実行中は押した時刻（`performance.now()`）を持つ。 */
type Generation =
  | { status: "idle"; notice: GenerationNotice | null }
  | { status: "running"; progress: GenerationProgress | null; startedAt: number };
const GENERATION_IDLE: Generation = { status: "idle", notice: null };

/** 並んだ候補の続きを探す「＋ 追加」の状態。`sequel`は続ける生成のジョブ。実行中は押した時刻（`performance.now()`）を持つ。 */
type More =
  | { status: "none" }
  | { status: "ready"; sequel: string }
  | { status: "running"; sequel: string; startedAt: number }
  | { status: "exhausted" };
const NO_MORE: More = { status: "none" };

const NO_NOTICES: readonly string[] = [];

/** 表示中の候補を作ったときの条件。 */
interface GeneratedConditions {
  /** 目的地が道路網から外れていて、backendが最寄りの行ける地点へ補正したか。 */
  destinationCorrected: boolean;
  /** 条件のとおりには出せなかったことの、backendの知らせの文。 */
  notices: readonly string[];
  /** 送った入力そのもの。編集で組んだ経路も同じ条件で評価する。 */
  input: GenerationInput;
  /** backendが実際に使った条件（応答の`conditions`。補った避け方・距離の許容幅・補正した目的地を含む）。 */
  applied: GenerationConditions;
}

export interface RouteGenerationInputs {
  conditions: GenerationConditionsState;
  origin: Coordinates;
  /** 出発地が実際の位置か（現在地を取れたか、地図で置いたか）。 */
  originLocated: boolean;
  departure: { at: Date; pinned: boolean };
  assumedSpeedKmh: number;
  /** 候補が並んでいるか（「条件が変わった」は比べる候補があるときだけ出す）。 */
  hasRoutes: boolean;
  /** 生成の結果（backendの並び＝先頭が最も良い候補）と、生成に使った距離の目標。候補0件は、前の候補が無いときだけ呼ぶ。 */
  onGenerated: (routes: RouteCandidate[], requestedKm: number | null) => void;
  /** 「＋ 追加」を押して、続きを探し始めた。 */
  onMoreStart: () => void;
  /** 「＋ 追加」で、新しい候補が見つかったか、並んだ候補が軽くなった。 */
  onMore: (found: MoreRoutes) => void;
  /** 押した「生成」の結果（候補・候補0件・失敗）。押した操作1回に1度。 */
  onOutcome: (outcome: RouteOutcomeKind) => void;
  /** 出発地が実際の位置でないまま「生成」を押した（生成せず、結果も知らせない）。 */
  onOriginMissing: () => void;
}

/** 押した「生成」・「作成」の結果の種類。候補0件と失敗を、候補が出たことと見分ける。 */
export type RouteOutcomeKind = "fresh" | "empty" | "failed";

/** `conditionsDirty`のときに画面へ出す文。 */
export const CONDITIONS_DIRTY_TEXT = translate("route.generation.conditionsDirty");

/**
 * ルート生成: 検証と送信、実行中の進み方、直近の案内（候補0件の理由・失敗の文言）、表示中の候補を作った条件と
 * いまのフォームのずれ。入力は生成と「条件が変わったか」の判定が同じ関数で組み立てる。
 */
export function useRouteGeneration({
  conditions,
  origin,
  originLocated,
  departure,
  assumedSpeedKmh,
  hasRoutes,
  onGenerated,
  onMoreStart,
  onMore,
  onOutcome,
  onOriginMissing,
}: RouteGenerationInputs) {
  const t = useTranslations();
  // 実行中は順番待ちか実行中かと経過時間を出し（ボタンの名前と「ルートの候補」欄）、終わった後は直近の案内を「ルートの候補」欄に残す。
  const [generation, setGeneration] = useState<Generation>(GENERATION_IDLE);
  const [generatedConditions, setGeneratedConditions] = useState<GeneratedConditions | null>(null);
  // 作っている生成をやめる口（作っていなければnull）。
  const runningAbort = useRef<AbortController | null>(null);
  const [more, setMore] = useState<More>(NO_MORE);
  // 探している続きをやめる口（探していなければnull）。
  const moreAbort = useRef<AbortController | null>(null);
  // 経過時間は問い合わせの応答に依らず、画面の時計で1秒ごとに数える
  // （docs/modules/frontend/route-settings-and-results.md「生成を待つ時間・投げる回数の根拠」）。
  const [now, setNow] = useState(() => performance.now());
  // 「結果を表示」を押してから、結果が届くまでか。
  const [finishing, setFinishing] = useState(false);
  const runningSince = generation.status === "running" ? generation.startedAt : null;
  const moreSince = more.status === "running" ? more.startedAt : null;
  const ticking = runningSince !== null || moreSince !== null;
  useEffect(() => {
    if (!ticking) return;
    const timer = window.setInterval(() => setNow(performance.now()), SECOND_MS);
    return () => window.clearInterval(timer);
  }, [ticking]);

  // 目的地は周回の間を外した値（覚えている目的地は送らない）。距離の目標を送るかも、周回の間はいつも送る値。
  const {
    loop,
    distanceTargeted,
    distanceInput,
    maxRoutesInput,
    waypoints,
    destination,
    roadAvoidance,
    costPreference,
    bands,
  } = conditions;
  // いまの条件から生成の入力を組み立てる。`destinationOverride`はbackendが補正した目的地。
  const buildCurrentGenerationInput = (destinationOverride?: Coordinates): GenerationInput => ({
    origin,
    distanceKm: distanceTargeted ? Number(distanceInput) : null,
    maxRoutes: Number(maxRoutesInput),
    assumedSpeedKmh,
    startTime: departure.at,
    startTimePinned: departure.pinned,
    roadAvoidance,
    costPreference,
    waypoints,
    destination: destinationOverride ?? destination,
    rideBands: bands,
  });

  // 表示中の候補を作った条件から変えたか。変えただけでは何も起きないことを知らせる。候補が無い間と、押した新しい条件で
  // 作り直している間は変えていないとする。
  const conditionsDirty =
    generatedConditions != null &&
    hasRoutes &&
    runningSince === null &&
    changedConditions(generatedConditions.input, buildCurrentGenerationInput()).length > 0;

  /** 探している続きをやめ、「＋ 追加」を押せる形へ戻す（探していなければ何もしない）。続きの投稿が返るのは待たない。 */
  const stopMore = useCallback(() => {
    const abort = moreAbort.current;
    if (abort === null) return;
    moreAbort.current = null;
    abort.abort();
    setMore((current) => (current.status === "running" ? { status: "ready", sequel: current.sequel } : current));
  }, []);

  /** 今の条件で生成する。`keptEdgeIds`を渡すと、道は探さず、その道の並びを今の条件で評価し直した1本にする。 */
  async function generate(keptEdgeIds?: string[]) {
    const startedAt = performance.now();
    setNow(startedAt);
    setFinishing(false);
    setGeneration({ status: "running", progress: null, startedAt });
    // 作っている間に押し直したら、前の生成はやめる（押し直した条件で作り直す）。
    runningAbort.current?.abort();
    stopMore();
    const abort = new AbortController();
    runningAbort.current = abort;
    let notice: GenerationNotice | null = null;
    try {
      const generationInput = buildCurrentGenerationInput();
      const {
        routes: candidates,
        conditions: used,
        noCandidatesReason,
        notices,
        sequel,
      } = await generateRoutes(
        {
          // 残すルートは1本で比べる相手が無いので、目標距離で並べさせない。
          ...buildGenerateRequest(keptEdgeIds ? { ...generationInput, distanceKm: null } : generationInput),
          ...(keptEdgeIds && {
            edit: { edge_ids: keptEdgeIds, base_edge_ids: keptEdgeIds, change: { kind: "keep" } },
          }),
        },
        (progress) => setGeneration({ status: "running", progress, startedAt }),
        abort.signal,
      );
      // 作り直しで0件なら、失敗と同じく前の候補とそれを作った条件と目的地のピンを残す（空で置き換えると、前の候補へ戻れない）。
      if (candidates.length > 0 || !hasRoutes) {
        // backendが目的地を補正したら、地図のピンも実際に使われた地点へ合わせる。待つ間に置き直したピンは、利用者が
        // 次に使う地点なので動かさない（送った目的地のままのときだけ書き換える）。
        const corrected = used.corrected_destination;
        if (corrected) {
          conditions.setDestination((current) => (current === generationInput.destination ? corrected : current));
        }
        // 並びはbackendのおすすめの順のまま（先頭が最も良い候補）。
        onGenerated(candidates, keptEdgeIds ? null : used.distance_km);
        setMore(sequel === null ? NO_MORE : { status: "ready", sequel });
        // 補正があったら補正後の地点で入力を組み直す（ピンも動かしたので、直後に「条件が変わった」にならない）。
        const generatedInput = corrected ? buildCurrentGenerationInput(corrected) : generationInput;
        setGeneratedConditions({
          destinationCorrected: Boolean(corrected),
          notices,
          input: generatedInput,
          applied: used,
        });
      }
      // 候補が出たことは「ルートの候補」の一覧と合図で分かるので、案内は候補0件のときだけ持つ。
      if (candidates.length === 0) {
        notice = {
          kind: "empty",
          message: noCandidatesReason ?? t("route.generation.noCandidates"),
        };
      }
      onOutcome(candidates.length > 0 ? "fresh" : "empty");
    } catch (error) {
      // やめた生成は、結果も案内も出さずに作る前の画面へ戻す（押し直したなら、新しい生成が進み方を持つ）。
      if (abort.signal.aborted) return;
      const message = errorMessage(error, t("route.generation.unknownError"));
      notice = { kind: "failed", message };
      debugLog("api:route", "ルート生成ハンドラで例外", { error: message }, "error");
      onOutcome("failed");
    } finally {
      if (runningAbort.current === abort) {
        runningAbort.current = null;
        setGeneration({ status: "idle", notice });
      }
    }
  }

  /** 作っている生成をやめ、すぐ作る前の画面へ戻す（作っていなければ何もしない）。生成の投稿が返るのは待たない。 */
  const cancel = useCallback(() => {
    const abort = runningAbort.current;
    if (abort === null) return;
    runningAbort.current = null;
    abort.abort();
    setGeneration({ status: "idle", notice: null });
  }, []);

  /** 並んだ候補の続きを探し、見つかった候補と軽くなった候補を`onMore`で渡す。探し尽くした・続きの材料が消えたか使えなくなったなら、もう押せない形にして知らせる。
   * 新しい候補が無くても続けて探せる（時間切れ・混み）か、探す途中で失敗したなら、知らせて押せるまま残す。 */
  async function searchMore() {
    if (more.status !== "ready") return;
    const { sequel } = more;
    const startedAt = performance.now();
    setNow(startedAt);
    setMore({ status: "running", sequel, startedAt });
    onMoreStart();
    const abort = new AbortController();
    moreAbort.current = abort;
    let next: More = { status: "ready", sequel };
    let notice: GenerationNotice | null = null;
    try {
      const found = await searchMoreRoutes(sequel, undefined, abort.signal);
      const { sequel: following, noCandidatesReason } = found;
      if (found.routes.length > 0 || found.renewed.length > 0) onMore(found);
      else if (following === null) notice = { kind: "empty", message: t("route.generation.moreExhausted"), more: true };
      else notice = { kind: "failed", message: noCandidatesReason ?? t("route.generation.unknownError"), more: true };
      next = following !== null ? { status: "ready", sequel: following } : { status: "exhausted" };
    } catch (error) {
      if (abort.signal.aborted) return;
      const message = errorMessage(error, t("route.generation.unknownError"));
      notice = { kind: "failed", message, more: true };
      if (error instanceof SequelLostError) next = { status: "exhausted" };
      debugLog("api:route", "ルートの続きの検索で例外", { error: message }, "error");
    } finally {
      if (moreAbort.current === abort) {
        moreAbort.current = null;
        setMore(next);
        // 生成を押し直していれば、案内はその生成が持つ。
        const shown = notice;
        if (shown !== null) {
          setGeneration((current) => (current.status === "idle" ? { status: "idle", notice: shown } : current));
        }
      }
    }
  }

  /** 今の条件で作れない理由（目的地へ向かうのに目的地が無い）。作れるならnull。この間は作っている最中でも送らない。 */
  const blocked: "noDestination" | null = !loop && destination === null ? "noDestination" : null;

  /** 生成する（作れない理由がある間は何もしない）。出発地が仮の地点のままなら、窓を出さずに出発地を求める
   * （仮の地点から作ったルートは利用者のいる場所と関係が無く、直すのは窓ではなく出発地の行でする）。 */
  async function submit() {
    if (blocked !== null) return;
    if (!originLocated) {
      clearNotice();
      onOriginMissing();
      return;
    }
    await generate();
  }

  /** 生成を頼む前の失敗を、生成の失敗と同じ所へ出す（実行中なら何もしない）。 */
  const fail = (message: string) =>
    setGeneration((current) =>
      current.status === "idle" ? { status: "idle", notice: { kind: "failed", message } } : current,
    );

  /** 直近の案内を消す（実行中なら何もしない）。 */
  const clearNotice = useCallback(() => {
    setGeneration((current) => (current.status === "idle" ? GENERATION_IDLE : current));
  }, []);

  /** 生成の結果（作った条件・案内）を消す。 */
  const clear = useCallback(() => {
    setGeneratedConditions(null);
    stopMore();
    setMore(NO_MORE);
    // 消した候補に向けた作り直しの失敗は、生成前の案内の場所へ持ち越さない。
    clearNotice();
  }, [clearNotice, stopMore]);

  /** 検索を切り上げるよう頼む。結果が届くまでに同じ所をもう一度押すと、次の生成を頼んでしまうので、頼めなかった時だけ押せる形へ戻す。 */
  async function showResult(finish: () => Promise<unknown>) {
    setFinishing(true);
    await finish().catch(() => setFinishing(false));
  }

  const running = generation.status === "running";
  const queued = generation.status === "running" && generation.progress?.status === "queued";
  const outcome: GenerationNotice | null = generation.status === "idle" ? generation.notice : null;
  const secondsSince = (since: number | null) =>
    since === null ? undefined : String(Math.round((now - since) / SECOND_MS));
  const seconds = secondsSince(runningSince);
  const moreSeconds = secondsSince(moreSince);
  const showable = generation.status === "running" ? (generation.progress?.showable ?? null) : null;

  return {
    submit,
    rideAgain: (edgeIds: string[]) => void generate(edgeIds),
    fail,
    cancel,
    running,
    /** 実行中の進み方の文言（押してからの経過秒。実行中でなければundefined）。 */
    progressLabel:
      seconds === undefined
        ? undefined
        : queued
          ? t("route.generation.queued")
          : t("route.generation.running", { seconds }),
    /** 押してからの経過秒の短い文言（実行中でなければundefined）。 */
    elapsedLabel: seconds === undefined ? undefined : t("route.generation.elapsed", { seconds }),
    /** 実行中の、候補がどこまでできたかの文言。 */
    stageLabel: showable
      ? t("route.generation.showable", { count: String(showable.count) })
      : t(queued ? "route.generation.queued" : "route.generation.making"),
    /** 検索を切り上げて、見つけたルートを出す（まだ見せられるルートがそろっていない・もう頼んだならnull）。 */
    showResult: showable && !finishing ? () => void showResult(showable.finish) : null,
    /** 押した「生成」の直近の案内（候補0件の理由か失敗）。候補が出たとき・実行中・まだ押していないときはnull。 */
    outcome,
    /** 今の条件で作れない理由（作れるならnull）。 */
    blocked,
    /** 表示中の候補を作った条件から、条件を変えたか。 */
    conditionsDirty,
    destinationCorrected: generatedConditions?.destinationCorrected ?? false,
    /** 表示中の候補に添える知らせ（指定した距離では着けない等）。 */
    notices: generatedConditions?.notices ?? NO_NOTICES,
    /** 表示中の候補を作った生成の入力（生成していなければnull）。 */
    generatedInput: generatedConditions?.input ?? null,
    /** 表示中の候補を作った生成で、backendが実際に使った条件（生成していなければnull）。 */
    appliedConditions: generatedConditions?.applied ?? null,
    /** 並んだ候補の続きを探す「＋ 追加」（続けて探せない生成の結果ならnull）。`state`は押せる・探している・もう見つからない。 */
    more:
      more.status === "none"
        ? null
        : {
            state: more.status,
            /** 探し始めてからの経過秒の短い文言（探していなければundefined）。 */
            elapsedLabel:
              moreSeconds === undefined ? undefined : t("route.generation.elapsed", { seconds: moreSeconds }),
            search: () => void searchMore(),
            cancel: stopMore,
          },
    clearNotice,
    clear,
  };
}
