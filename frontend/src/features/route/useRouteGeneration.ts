"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";

import { debugLog } from "@/lib/debugLog";
import { translate } from "@/i18n/config";
import { errorMessage } from "@/lib/apiError";
import { SECOND_MS } from "@/lib/duration";
import { useRouteFormSubmit } from "@/features/route/RouteForm/useRouteFormSubmit";
import { buildGenerateRequest, conditionChanges, type GenerationInput } from "@/features/route/generationRequest";
import { generateRoutes, type GenerationProgress } from "@/features/route/routeApi";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import type { GenerationConditionsSnapshot } from "@/features/route/savedConditions";
import type { Coordinates, GenerationConditions, RouteCandidate } from "@/types/route";

/** 押した「生成」の直近の結果。失敗は前の候補を残したまま出すため、候補0件の理由と分けて持つ。 */
export type GenerationNotice = { kind: "failed" | "empty"; message: string };

/** ルート生成の進み方。同時に成り立つのは1つだけ。実行中は押した時刻（`performance.now()`）を持つ。 */
type Generation =
  | { status: "idle"; notice: GenerationNotice | null }
  | { status: "running"; progress: GenerationProgress | null; startedAt: number };
const GENERATION_IDLE: Generation = { status: "idle", notice: null };

/** 表示中の候補を作ったときの条件。取っておいて`restore`で戻せる。 */
export interface GeneratedConditions {
  /** 押したときの条件の入力（目的地は補正後の地点）。前の候補へ戻すとき、条件の入力もこれへ戻す。 */
  snapshot: GenerationConditionsSnapshot;
  /** 目的地が道路網から外れていて、backendが最寄りの行ける地点へ補正したか。 */
  destinationCorrected: boolean;
  /** 送った入力そのもの。乗り換えで合成した経路も同じ条件で評価する。 */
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
  /** 生成の結果（backendの並び＝先頭が最も良い候補）。候補0件でも呼ぶ。 */
  onGenerated: (routes: RouteCandidate[]) => void;
  /** 押した「生成」の結果（候補・候補0件・失敗・入力の誤り）。どれも「ルート結果」でしか中身が見えない。 */
  onOutcome: (outcome: RouteOutcomeKind) => void;
  /** 出発地が実際の位置でないまま「生成」を押した（生成せず、結果も知らせない）。 */
  onOriginMissing: () => void;
}

/** 押した「生成」・「作成」の結果の種類。候補0件・失敗・やめたことを、候補が出たことと見分ける。 */
export type RouteOutcomeKind = "fresh" | "empty" | "failed" | "cancelled";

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
  onOutcome,
  onOriginMissing,
}: RouteGenerationInputs) {
  const t = useTranslations();
  // 実行中は順番待ちか実行中かと経過時間を出し（ボタンの名前と「ルート結果」欄）、終わった後は直近の案内を「ルート結果」欄に残す。
  const [generation, setGeneration] = useState<Generation>(GENERATION_IDLE);
  const [generatedConditions, setGeneratedConditions] = useState<GeneratedConditions | null>(null);
  // 作っている生成をやめる口（作っていなければnull）。
  const runningAbort = useRef<AbortController | null>(null);
  // 経過時間は問い合わせの応答に依らず、画面の時計で1秒ごとに数える
  // （docs/modules/frontend/route-settings-and-results.md「生成を待つ時間・投げる回数の根拠」）。
  const [now, setNow] = useState(() => performance.now());
  const runningSince = generation.status === "running" ? generation.startedAt : null;
  useEffect(() => {
    if (runningSince === null) return;
    const timer = window.setInterval(() => setNow(performance.now()), SECOND_MS);
    return () => window.clearInterval(timer);
  }, [runningSince]);

  // 目的地は周回の間を外した値（覚えている目的地は送らない）。距離の目標を送るかも、周回の間はいつも送る値。
  const { costPreference, destination, distanceTargeted } = conditions;
  const { loop, distance, waypoints, maxRoutes, roadAvoidance } = conditions.snapshot;
  // いまの条件から生成の入力を組み立てる。`destinationOverride`はbackendが補正した目的地。
  const buildCurrentGenerationInput = (destinationOverride?: Coordinates): GenerationInput => ({
    origin,
    distanceKm: distanceTargeted ? Number(distance) : null,
    maxRoutes: Number(maxRoutes),
    assumedSpeedKmh,
    startTime: departure.at,
    startTimePinned: departure.pinned,
    roadAvoidance,
    costPreference,
    waypoints,
    destination: destinationOverride ?? destination,
  });

  // 表示中の候補を作った条件から変えた所（候補が無ければnull）。変えただけでは何も起きないことを知らせる。
  const changes =
    generatedConditions != null && hasRoutes
      ? conditionChanges(generatedConditions.input, buildCurrentGenerationInput())
      : null;

  async function generate() {
    const startedAt = performance.now();
    setNow(startedAt);
    setGeneration({ status: "running", progress: null, startedAt });
    // 作っている間に押し直したら、前の生成はやめる（押し直した条件で作り直す）。
    runningAbort.current?.abort();
    const abort = new AbortController();
    runningAbort.current = abort;
    let notice: GenerationNotice | null = null;
    const snapshot = conditions.snapshot;
    try {
      const generationInput = buildCurrentGenerationInput();
      const {
        routes: candidates,
        conditions: used,
        noCandidatesReason,
      } = await generateRoutes(
        buildGenerateRequest(generationInput),
        (progress) => setGeneration({ status: "running", progress, startedAt }),
        abort.signal,
      );
      // backendが目的地を補正したら、地図のピンも実際に使われた地点へ合わせる。待つ間に置き直したピンは、利用者が
      // 次に使う地点なので動かさない（送った目的地のままのときだけ書き換える）。
      const corrected = used.corrected_destination;
      if (corrected) {
        conditions.setDestination((current) => (current === generationInput.destination ? corrected : current));
      }
      // 並びはbackendの費用の順のまま（先頭が最も良い候補。一覧は最速の印の1本を基準として別に先頭へ置く）。
      onGenerated(candidates);
      // 補正があったら補正後の地点で入力を組み直す（ピンも動かしたので、直後に「条件が変わった」にならない）。
      const generatedInput = corrected ? buildCurrentGenerationInput(corrected) : generationInput;
      setGeneratedConditions({
        snapshot: corrected ? { ...snapshot, destination: corrected } : snapshot,
        destinationCorrected: Boolean(corrected),
        input: generatedInput,
        applied: used,
      });
      // 候補が出たことは「ルート結果」の一覧と合図で分かるので、案内は候補0件のときだけ持つ。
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
    onOutcome("cancelled");
  }, [onOutcome]);

  const routeFormSubmit = useRouteFormSubmit({ loop, destinationSet: destination !== null });

  /** 検証して生成する。入力の誤りも押した結果として知らせる。出発地が仮の地点のままなら、誤りの窓を出さずに出発地を求める
   * （仮の地点から作ったルートは利用者のいる場所と関係が無く、直すのは窓ではなく出発地の行でする）。 */
  async function submit() {
    if (!originLocated) {
      clearNotice();
      onOriginMissing();
      return;
    }
    if (routeFormSubmit.check()) await generate();
    else onOutcome("failed");
  }

  /** 直近の案内（入力の誤りを含む）を消す（実行中なら何もしない）。 */
  const { clear: clearFormError } = routeFormSubmit;
  const clearNotice = useCallback(() => {
    clearFormError();
    setGeneration((current) => (current.status === "idle" ? GENERATION_IDLE : current));
  }, [clearFormError]);

  /** 取っておいた作った条件へ戻す（案内は消す）。 */
  const restore = useCallback(
    (generated: GeneratedConditions | null) => {
      setGeneratedConditions(generated);
      clearNotice();
    },
    [clearNotice],
  );

  /** 生成の結果（作った条件・案内）を消す。 */
  const clear = useCallback(() => {
    setGeneratedConditions(null);
    // 消した候補に向けた作り直しの失敗は、生成前の案内の場所へ持ち越さない。
    clearNotice();
  }, [clearNotice]);

  const running = generation.status === "running";
  const queued = generation.status === "running" && generation.progress?.status === "queued";
  // 入力の誤りは生成の前に止まるので、直前の生成の結果より先に出す。
  const outcome: GenerationNotice | null = routeFormSubmit.error
    ? { kind: "failed", message: routeFormSubmit.error }
    : generation.status === "idle"
      ? generation.notice
      : null;

  return {
    submit,
    cancel,
    running,
    /** 実行中の進み方の文言（押してからの経過秒。実行中でなければundefined）。 */
    progressLabel:
      runningSince === null
        ? undefined
        : queued
          ? t("route.generation.queued")
          : t("route.generation.running", { seconds: String(Math.round((now - runningSince) / SECOND_MS)) }),
    /** 押した「生成」の直近の案内（候補0件の理由・入力の誤りか失敗）。候補が出たとき・実行中・まだ押していないときはnull。 */
    outcome,
    /** 今の条件で作れない理由（作れるならnull）。 */
    blocked: routeFormSubmit.blocked,
    /** 表示中の候補を作った条件から変えた所の言葉（`conditionChanges`）。候補が無ければnull。 */
    changes,
    conditionsDirty: changes !== null && changes.length > 0,
    /** 表示中の候補を作った条件（生成していなければnull。`restore`で戻せる）。 */
    generated: generatedConditions,
    destinationCorrected: generatedConditions?.destinationCorrected ?? false,
    /** 表示中の候補を作った生成の入力（生成していなければnull）。 */
    generatedInput: generatedConditions?.input ?? null,
    /** 表示中の候補を作った生成で、backendが実際に使った条件（生成していなければnull）。 */
    appliedConditions: generatedConditions?.applied ?? null,
    clearNotice,
    restore,
    clear,
  };
}
