"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { flushSync } from "react-dom";

import { useClientConfig } from "@/hooks/useClientConfig";
import { translate } from "@/i18n/config";
import { errorMessage } from "@/lib/apiError";
import { useIsomorphicLayoutEffect } from "@/hooks/useIsomorphicLayoutEffect";
import { CLIENT_TUNING_IDS, clientTuningValue } from "@/lib/clientConfig";
import { buildGenerateRequest, type GenerationInput } from "@/features/route/generationRequest";
import { generateRoutes } from "@/features/route/routeApi";
import type { SplicedSegment, StretchAlternative } from "@/features/route/routeSplice";
import { useSpliceOptions } from "@/features/route/useSpliceOptions";
import type RouteSplicePanel from "@/features/route/RouteSplicePanel/RouteSplicePanel";
import type { RouteCandidate } from "@/types/route";

/** 区間の乗り換えの進み方。 */
type SpliceTask = { status: "idle"; error: string | null } | { status: "previewing" } | { status: "applying" };
const SPLICE_IDLE: SpliceTask = { status: "idle", error: null };
/** 評価の結果。0本ならbackendの理由、待つ間に編集が効かなくなったら`stale`。 */
type SpliceEvaluation = { spliced: RouteCandidate } | { reason: string } | "stale";

/** 区間の乗り換えの編集1回ぶん。 */
interface SpliceSession {
  /** 始めた1回の印。同じ候補・同じ生成から始め直しても別の印になり、評価を待つ間に始め直した編集を前の編集と見分ける。 */
  token: symbol;
  /** 編集を始めたときの候補を作った生成。作り直す・消すと、この編集は効かなくなる（候補のidは作り直しでも
   * 同じ値が振られうるため、idだけでは別の候補を指したまま残る）。 */
  basis: GenerationInput;
  /** 編集の元にした候補。 */
  routeId: string;
  /** 適用した乗り換えを積み上げる。各要素の範囲は「適用した時点の経路」に対する位置のため、
   * 途中だけを外すことはできない（戻せるのは直前の1手）。 */
  applied: StretchAlternative[];
  /** 地図で選んでいる入れ替え先（`spliceOptions`の位置）。入れ替え先が無ければ何も指さない。 */
  focused: number | null;
  /** 「評価する」で評価した結果。組み合わせをキーに覚え、選び直して戻ったときに投げ直さない
   * （生成APIには回数の上限がある）。 */
  previews: Record<string, RouteCandidate>;
  /** 評価を待つ間に「作る」を押すと、作る側へ移り、待っている評価のあとに作る。作る間の押し直しは何もしない。
   * 失敗は押した場所（編集パネル）に出す。 */
  task: SpliceTask;
  /** 編集が終わる・入れ替わると、待っている評価の生成を backend ごとやめる（評価は生成の回数に数えられる）。 */
  abort: AbortController;
}
const NO_ALTERNATIVES: StretchAlternative[] = [];
/** 始めたとき・入れ替えの並びが変わったときに選んでいる入れ替え先（1本目）。並びが変わると位置が別の入れ替え先を指すので、選び直す。 */
const INITIAL_FOCUS: number | null = 0;

/** 適用した乗り換えを入れ替え、前の失敗の文言を消す（処理中の状態は残す）。 */
const withApplied = (session: SpliceSession, applied: StretchAlternative[]): SpliceSession => ({
  ...session,
  applied,
  focused: INITIAL_FOCUS,
  task: session.task.status === "idle" ? SPLICE_IDLE : session.task,
});

const sameEdges = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((edgeId, index) => edgeId === b[index]);

interface SpliceSessionInputs {
  /** 候補の一覧（編集の元と乗り換え先はここから引く）。 */
  routes: RouteCandidate[];
  /** 表示中の候補を作った生成の入力。合成した経路も同じ条件で評価する（同じ並びへ入るため、条件が違うと
   * 比べられない値で順位が決まる）。変わると（作り直す・消す）編集は終わる。 */
  generatedInput: GenerationInput | null;
  /** 候補を選んでいるか。 */
  hasSelectedRoute: boolean;
  /** 作った経路と元にした候補。作った経路が既にある候補と同じ道なら、作らずにその候補を渡す。 */
  onApplied: (result: { created: RouteCandidate; originId: string } | { existingRoute: RouteCandidate }) => void;
  /** 乗り換え先の帯を始めた・選んだ・入れ替えた・戻したときに、描いた帯へ地図を寄せる。 */
  onShowStretches?: () => void;
}

/** 地図へ渡す乗り換えの値（`MapView`の同名のprops）。 */
interface SpliceMapProps {
  /** 乗り換え先の帯（相手側の形）。indexは地図のタップから選択肢を引き戻す。 */
  spliceStretches: { index: number; coordinates: GeoJSON.Position[]; replaced: GeoJSON.Position[]; focused: boolean }[];
  /** いま作っているルート（編集していなければnull）。 */
  splicedRoute: readonly GeoJSON.Position[] | null;
  /** いま作っているルートの区間（今のルートと同じ描き方で描く）。編集していなければnull。 */
  splicedSegments: readonly SplicedSegment[] | null;
  onSpliceStretchSelect: (index: number) => void;
}

export interface SpliceSessionView {
  /** 編集の元の候補。編集していなければnull。あれば「ルートの候補」の同じ場所が編集面になる。 */
  editingRoute: RouteCandidate | null;
  /** 表示中の候補から編集を始められるか（入口を出すか）。 */
  canStart: boolean;
  /** 候補を元に編集を始める（空から始まる）。 */
  start: (routeId: string) => void;
  map: SpliceMapProps;
  /** 編集面（`RouteSplicePanel`）へ渡す値。編集していなければnull。候補の名前は一覧が付ける。 */
  panel: Omit<ComponentProps<typeof RouteSplicePanel>, "nameOf" | "catalog"> | null;
}

/**
 * 区間の乗り換え（候補の区間を別の候補の道へ差し替えて新しいルートを作る編集）の状態と操作。
 * 乗り換え先はEdge idの集合の演算だけで求め（軸の計算式は持たない）、組み合わせた経路の評価はbackendが行う。
 */
export function useSpliceSession({
  routes,
  generatedInput,
  hasSelectedRoute,
  onApplied,
  onShowStretches,
}: SpliceSessionInputs): SpliceSessionView {
  const clientConfig = useClientConfig();
  // 始めると空から始まり、抜けると中身ごと消える（前回の編集の残りを次へ持ち込まない）。
  const [session, setSplice] = useState<SpliceSession | null>(null);
  // 編集中の候補は`routes`から引く——候補が入れ替わったときに編集だけが残ると、地図の地点の編集・候補の選択が
  // 黙って効かないままになる。
  const editingRoute =
    session !== null && session.basis === generatedInput
      ? (routes.find((route) => route.id === session.routeId) ?? null)
      : null;
  const splice = editingRoute === null ? null : session;
  // 編集が終わる（やめる・作る・作り直す・候補を消す・編集中の候補が無くなる）・始め直すと、前の編集の評価をやめる。
  const liveAbort = splice?.abort;
  useEffect(() => () => liveAbort?.abort(), [liveAbort]);
  const updateSplice = (next: (current: SpliceSession) => SpliceSession) =>
    setSplice((current) => (current === null ? null : next(current)));
  const editingRouteId = splice?.routeId ?? null;
  const appliedAlternatives = splice?.applied ?? NO_ALTERNATIVES;
  const spliceTask = splice?.task ?? SPLICE_IDLE;
  const setSpliceTask = (task: SpliceTask) => updateSplice((current) => ({ ...current, task }));
  // 帯を変える操作は、変えた帯を描き切ってから寄せる（寄せる側は描いた帯を読む）。
  const changeStretches = useCallback(
    (change: () => void) => {
      flushSync(change);
      onShowStretches?.();
    },
    [onShowStretches],
  );
  // いま効いている編集。評価を待った後は、押した時点に閉じ込めた値ではなくこれを見る（待つ間に作り直す・消す・やめる・
  // 始め直すと、押した編集はもう効いていない）。描画の確定と同時に控え、確定の後に届いた評価が前の値を読まないようにする。
  const liveSplice = useRef<SpliceSession | null>(null);
  useIsomorphicLayoutEffect(() => {
    liveSplice.current = splice;
  });
  const isLive = (token: symbol) => liveSplice.current?.token === token;

  // 区間を割る下限（km）。**引けないときは乗り換えの候補を作らない**——ここで既定を
  // 作ると、較正したのとは別の切り方（下限なし＝共有地点すべてで割る）で黙って動く。
  const minStretchKm = clientTuningValue(clientConfig, CLIENT_TUNING_IDS.minStretchKm);
  const { splicedShape, spliceOptions, spliceStretchFeatures, splicedSegments } = useSpliceOptions(
    routes,
    editingRouteId,
    appliedAlternatives,
    minStretchKm,
  );

  // 全部を1つの候補の道へ乗り換えると、既にある候補そのものになる。
  const sameRouteAs = (candidate: RouteCandidate) =>
    routes.find((route) => sameEdges(route.edge_ids, candidate.edge_ids)) ?? null;
  const changeApplied = (next: (applied: StretchAlternative[]) => StretchAlternative[]) =>
    changeStretches(() => updateSplice((current) => withApplied(current, next(current.applied))));

  // 適用した順で識別する。同じ位置でも積み上げた経緯が違えば別の経路になるため順番を含める。
  const spliceChoiceKey = appliedAlternatives
    .map((item, index) => `${index}:${item.candidateId}:${item.stretch.start}-${item.stretch.end}`)
    .join("|");
  const splicePreview = splice?.previews[spliceChoiceKey] ?? null;
  // 地図の帯を押したら、その入れ替え先を選ぶだけ（入れ替えはボタンで行う）。
  const handleSpliceStretchSelect = useCallback(
    (index: number) => {
      if (!spliceOptions[index]) return;
      changeStretches(() => setSplice((current) => current && { ...current, focused: index }));
    },
    [spliceOptions, changeStretches],
  );
  const focusedIndex = splice?.focused ?? null;
  // 選んでいる入れ替え先へ入れ替える。作成中は入れ替えない（作るのは押した時点の組み合わせで、作ると編集を閉じるため、
  // 待つ間の入れ替えは黙って消える）。
  const handleSwapFocused = () => {
    const option = focusedIndex === null ? undefined : spliceOptions[focusedIndex];
    if (!option) return;
    changeStretches(() =>
      setSplice(
        (current) =>
          current &&
          (current.task.status === "applying" ? current : withApplied(current, [...current.applied, option])),
      ),
    );
  };
  const mapStretches = useMemo(
    () => spliceStretchFeatures.map((stretch) => ({ ...stretch, focused: stretch.index === focusedIndex })),
    [spliceStretchFeatures, focusedIndex],
  );

  const canEvaluate = splice !== null && splicedShape !== null && appliedAlternatives.length > 0;
  // 待っている処理（`from`）を終える。待つ間に評価から作る側へ移っていたら、作る側が終える。
  const endTask = (from: SpliceTask["status"], task: SpliceTask) =>
    updateSplice((current) => (current.task.status === from ? { ...current, task } : current));
  const failTask = (token: symbol, from: SpliceTask["status"], error: unknown) => {
    if (isLive(token))
      endTask(from, { status: "idle", error: errorMessage(error, translate("route.splice.evaluateFailed")) });
  };
  // 待っている評価。評価を待つ間に「作る」を押すと、同じ組み合わせなら投げ直さずにこれを待つ。
  const pendingEvaluation = useRef<{ token: symbol; key: string; result: Promise<SpliceEvaluation> } | null>(null);

  // 選んだ組み合わせをbackendで評価する（frontendは経路を組み立てるだけ）。差分の表示と「作る」で同じものを使い、
  // 評価済みなら投げ直さない。
  // 評価を待つ間に編集が効かなくなったら、評価を捨てて何も書かない（`stale`）。0本ならbackendの理由を返す。
  async function evaluateSplicedRoute(): Promise<SpliceEvaluation> {
    if (!canEvaluate) throw new Error("評価できない編集を評価しようとした");
    const cached = splice.previews[spliceChoiceKey];
    if (cached) return { spliced: cached };
    const pending = pendingEvaluation.current;
    if (pending?.token === splice.token && pending.key === spliceChoiceKey) return pending.result;
    const result = requestEvaluation();
    pendingEvaluation.current = { token: splice.token, key: spliceChoiceKey, result };
    try {
      return await result;
    } finally {
      if (pendingEvaluation.current?.result === result) pendingEvaluation.current = null;
    }
  }

  async function requestEvaluation(): Promise<SpliceEvaluation> {
    if (!canEvaluate) throw new Error("評価できない編集を評価しようとした");
    // 表示中の候補を作った条件（編集を始めたときの生成の入力）で評価する（いまのフォームだと、生成後に重みを
    // 変えた1本だけ別の条件で並ぶ）。
    const { routes: candidates, noCandidatesReason } = await generateRoutes(
      { ...buildGenerateRequest(splice.basis), spliced_edge_ids: splicedShape.edgeIds },
      undefined,
      splice.abort.signal,
    );
    if (!isLive(splice.token)) return "stale";
    const spliced = candidates[0];
    if (!spliced) return { reason: noCandidatesReason ?? translate("route.splice.notEvaluated") };
    updateSplice((current) => ({ ...current, previews: { ...current.previews, [spliceChoiceKey]: spliced } }));
    return { spliced };
  }

  // 作る前に、この組み合わせで何が変わるかを見る（評価はbackendでしか出せないので、押したときだけ投げる）。
  async function handlePreviewSplice() {
    if (!canEvaluate || spliceTask.status !== "idle") return;
    const { token } = splice;
    setSpliceTask({ status: "previewing" });
    try {
      const evaluated = await evaluateSplicedRoute();
      if (evaluated === "stale") return;
      endTask("previewing", "reason" in evaluated ? { status: "idle", error: evaluated.reason } : SPLICE_IDLE);
    } catch (error) {
      failTask(token, "previewing", error);
    }
  }

  async function handleApplySplice() {
    if (!canEvaluate || spliceTask.status === "applying") return;
    const { token } = splice;
    setSpliceTask({ status: "applying" });
    try {
      const evaluated = await evaluateSplicedRoute();
      if (evaluated === "stale") return;
      if ("reason" in evaluated) {
        endTask("applying", { status: "idle", error: evaluated.reason });
        return;
      }
      const { spliced } = evaluated;
      // 既にある候補と同じ道なら、並べずにその候補を選ぶ。
      const sameRoute = sameRouteAs(spliced);
      onApplied(sameRoute ? { existingRoute: sameRoute } : { created: spliced, originId: splice.routeId });
      setSplice(null);
    } catch (error) {
      failTask(token, "applying", error);
    }
  }

  return {
    editingRoute,
    // 周回も目的地ルートも乗り換えの元にできる（評価は表示中の候補を作った生成の入力で投げ、backendが終点［目的地、
    // 無ければ出発地］へ着くかを確かめる）。区間を割る下限を引けない間（画面の設定が取れていない）は出さない。
    // 取れていないことはヘッダーの印が知らせる。
    canStart: generatedInput !== null && routes.length > 1 && hasSelectedRoute && minStretchKm !== undefined,
    start: (routeId) => {
      if (generatedInput)
        changeStretches(() =>
          setSplice({
            token: Symbol(),
            basis: generatedInput,
            routeId,
            applied: [],
            focused: INITIAL_FOCUS,
            previews: {},
            task: SPLICE_IDLE,
            abort: new AbortController(),
          }),
        );
    },
    map: {
      spliceStretches: mapStretches,
      splicedRoute: splicedShape ? splicedShape.coordinates : null,
      splicedSegments: editingRoute === null ? null : splicedSegments,
      onSpliceStretchSelect: handleSpliceStretchSelect,
    },
    panel:
      editingRoute === null
        ? null
        : {
            displayed: editingRoute,
            onCancel: () => setSplice(null),
            appliedCount: appliedAlternatives.length,
            hasAlternatives: spliceStretchFeatures.length > 0,
            focusedIndex: focusedIndex !== null && spliceOptions[focusedIndex] !== undefined ? focusedIndex : null,
            swapCount: spliceOptions.length,
            onFocus: handleSpliceStretchSelect,
            onSwap: handleSwapFocused,
            onUndo: () => changeApplied((applied) => applied.slice(0, -1)),
            onReset: () => changeApplied(() => []),
            preview: splicePreview,
            sameRouteId: splicePreview ? (sameRouteAs(splicePreview)?.id ?? null) : null,
            previewing: spliceTask.status === "previewing",
            onPreview: handlePreviewSplice,
            onApply: handleApplySplice,
            error: spliceTask.status === "idle" ? spliceTask.error : null,
            applying: spliceTask.status === "applying",
          },
  };
}
