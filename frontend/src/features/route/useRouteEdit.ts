"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";

import {
  detoursIn,
  drawnRequests,
  drawnSearchOn,
  MAX_DETOURS,
  type Detour,
  type DrawnSearch,
} from "@/features/route/drawnSearch";
import { buildGenerateRequest, type GenerationInput } from "@/features/route/generationRequest";
import { changedStretches, type PairedStretch, type RouteStretch } from "@/features/route/pairedStretches";
import { reverseRequest } from "@/features/route/reverseRequest";
import { generateRoutes, sleep } from "@/features/route/routeApi";
import type { RouteFigures } from "@/features/route/routeFigures";
import { rangeFigures, rangeFiguresAfter, type RouteRange } from "@/features/route/routeRange";
import type { CandidateSort } from "@/features/route/routeTabLabel";
import { useRouteEditLook } from "@/features/route/useRouteEditLook";
import { weakSpotsOf, type WeakSpot } from "@/features/route/weakSpots";
import { ApiHttpError } from "@/lib/apiClient";
import { errorMessage } from "@/lib/apiError";
import type { RouteEditLook } from "@/lib/mapDisplay/routeEditLook";
import { nearestIndex, routeEdgeKms, routeTrack, trackBetween } from "@/lib/routeDistance";
import type { RideBand, RouteCandidate, RouteGenerateRequest } from "@/types/route";

/** 生成の口が1分あたりの回数の上限か順番待ちの上限で断ったとき（429）に、頼み直すまで待つ時間と回数。上限が戻る1分を越えて待つ。 */
const BUSY_STATUS = 429;
const BUSY_WAIT_MS = 8000;
const BUSY_RETRIES = 8;

/** 編集中のルートの形。 */
interface Shape {
  /** 変更した所を数える元。逆回りにしたら、逆回りにした形から数え直す。 */
  readonly base: RouteCandidate;
  readonly current: RouteCandidate;
  readonly reversed: boolean;
}

/** 変更の候補1つ。`now`は変更しない今の形。 */
export interface EditOption {
  readonly name: string;
  readonly now: boolean;
  /** 選んで変更したあとの形。 */
  readonly shape: Shape;
  /** 見比べる範囲。どの候補も、同じ地点から同じ地点まで。 */
  readonly range: RouteRange;
  /** その範囲だけの値。 */
  readonly section: RouteFigures;
  /** ルート全体が変わる候補（逆回り）か。 */
  readonly whole: boolean;
}

/** 変更した所1つ（道のりは編集中のルートの上のkm）。 */
export interface RouteEdit {
  readonly startKm: number;
  readonly endKm: number;
  readonly stretch: PairedStretch;
  readonly path: readonly [number, number][];
}

interface Session extends Shape {
  readonly basis: GenerationInput;
  /** 編集を始めたルートのid。 */
  readonly routeId: string;
  /** 変更する前の形を、古い順に。 */
  readonly history: readonly Shape[];
  readonly drawing: boolean;
  readonly band: RideBand | null;
  readonly options: readonly EditOption[] | null;
  /** 選んでいる候補のルートのid。 */
  readonly chosenId: string | null;
  readonly sort: CandidateSort;
  /** 囲んでいる所。難所の並びの続きに、変更した所を数える。 */
  readonly focus: number | null;
  /** スマホの板を開いているか。 */
  readonly open: boolean;
  /** 待っている操作の知らせ。待っていなければnull。 */
  readonly busy: string | null;
  readonly error: string | null;
  readonly abort: AbortController;
}

/** 候補を並べる前の、変え方を選ぶ状態。 */
const CHOOSING_HOW = {
  drawing: false,
  band: null,
  options: null,
  chosenId: null,
  focus: null,
  error: null,
} as const;

/** 変更した所がこれより短ければ、地図で囲む線をこの長さ（km）だけ前後へ伸ばす。寄り道を外しただけの変更は長さが無く、そのままでは線にならない。 */
const EDIT_EDGE_KM = 0.01;

const NO_EDITS: readonly RouteEdit[] = [];
const NO_SPOTS: readonly WeakSpot[] = [];

export interface RouteEditPanelProps {
  /** 見せているルートと、比べる相手（候補が並ぶ間は変更する前、ほかは編集を始めたルート）。 */
  readonly shown: RouteCandidate;
  readonly from: RouteCandidate;
  readonly reversed: boolean;
  readonly canReverse: boolean;
  readonly spots: readonly WeakSpot[];
  readonly edits: readonly RouteEdit[];
  readonly open: boolean;
  readonly onOpen: (open: boolean) => void;
  readonly focus: number | null;
  readonly onFocus: (index: number) => void;
  readonly options: readonly EditOption[] | null;
  readonly chosen: EditOption | null;
  readonly onChoose: (routeId: string) => void;
  readonly sort: CandidateSort;
  readonly onSort: (sort: CandidateSort) => void;
  /** 編集中のルートを、選んでいる候補に変える。 */
  readonly onTake: () => void;
  readonly onDraw: () => void;
  readonly onReverse: () => void;
  /** 変更した所を1つだけ取り消す（`edits`の並びの番号）。 */
  readonly onRestore: (index: number) => void;
  readonly onRestoreDirection: () => void;
  readonly onUndo: () => void;
  readonly onReset: () => void;
  /** 「1つ戻す」が押せるか。ルートを変えていなくても、描いている間と候補が並ぶ間は、変え方を選ぶ所へ戻れる。 */
  readonly canUndo: boolean;
  /** ルートを変えた回数（戻した分は引く）。 */
  readonly changeCount: number;
  readonly changed: boolean;
  /** 編集したルートを、ルートの候補に加える。 */
  readonly onApply: () => void;
  readonly onCancel: () => void;
  readonly busy: string | null;
  readonly error: string | null;
}

export interface RouteEditView {
  editingRoute: RouteCandidate | null;
  /** 見せているルート（候補が並ぶ間は選んでいる候補、ほかは編集中のルート）。 */
  shownRoute: RouteCandidate | null;
  canStart: boolean;
  start: (routeId: string) => void;
  look: RouteEditLook | null;
  /** 道指定で描く間の値。 */
  draw: { drawing: boolean; band: RideBand | null; drawn: (band: RideBand) => void; end: () => void };
  panel: RouteEditPanelProps | null;
}

const sameRoute = (a: RouteCandidate, b: RouteCandidate) =>
  a.edge_ids.length === b.edge_ids.length && a.edge_ids.every((id, i) => id === b.edge_ids[i]);

const wholeRange = (route: RouteCandidate): RouteRange => ({
  route,
  loKm: 0,
  hiKm: route.point_distances_m[route.point_distances_m.length - 1] / 1000,
});

/** `placed`が通る経由地の、`route`の上の所（道の境の番号）。 */
function waypointsOn(placed: RouteCandidate, route: RouteCandidate): RouteStretch[] {
  const kms = routeEdgeKms(placed);
  const nodes = new Set(placed.waypoint_distances_km.map((km) => placed.node_ids[nearestIndex(kms, km)]));
  return route.node_ids.flatMap((id, i) => (nodes.has(id) ? [{ start: i, end: i }] : []));
}

const shapeOf = ({ base, current, reversed }: Shape): Shape => ({ base, current, reversed });

let made = 0;
/** 生成の口は毎回同じidを返すので、候補の中で重ならないidを振る。 */
const numbered = (route: RouteCandidate): RouteCandidate => ({ ...route, id: `edit-option-${++made}` });

/** 次の形にして、前の形を「1つ戻す」で戻れるようにする。 */
const changedTo = (session: Session, shape: Shape): Partial<Session> => ({
  ...CHOOSING_HOW,
  ...shapeOf(shape),
  history: [...session.history, shapeOf(session)],
});

/**
 * ルート編集: 選んだ1本を、変え方（道指定・逆回り）を選ぶ → 候補が並ぶ → 1つ選んで変更する、の流れで直す。候補はどれも生成の口が
 * 作って評価したルート全体1本。作り直した候補（`generatedInput`）に替わったら終わる。
 */
export function useRouteEdit({
  routes,
  generatedInput,
  hasSelectedRoute,
  onApplied,
  onShowWhole,
}: {
  routes: RouteCandidate[];
  generatedInput: GenerationInput | null;
  hasSelectedRoute: boolean;
  onApplied: (result: { created: RouteCandidate; originId: string } | { existingRoute: RouteCandidate }) => void;
  /** ルート全体が変わる候補を出したときに呼ぶ。 */
  onShowWhole: (path: readonly GeoJSON.Position[]) => void;
}): RouteEditView {
  const t = useTranslations("route.edit");
  const [stored, setSession] = useState<Session | null>(null);
  const editingRoute =
    stored !== null && stored.basis === generatedInput
      ? (routes.find(({ id }) => id === stored.routeId) ?? null)
      : null;
  const session = editingRoute === null ? null : stored;
  const abort = session?.abort;
  useEffect(() => () => abort?.abort(), [abort]);
  const patch = useCallback((next: Partial<Session> | ((current: Session) => Partial<Session>)) => {
    setSession((current) =>
      current === null ? null : { ...current, ...(typeof next === "function" ? next(current) : next) },
    );
  }, []);

  const ask = async ({ abort: { signal } }: Session, request: RouteGenerateRequest) => {
    for (let left = BUSY_RETRIES; ; left -= 1) {
      try {
        return await generateRoutes(request, undefined, signal);
      } catch (error) {
        if (!(error instanceof ApiHttpError) || error.status !== BUSY_STATUS || left === 0) throw error;
        signal.throwIfAborted();
        patch({ busy: t("busy.limited") });
        await sleep(BUSY_WAIT_MS, signal);
        signal.throwIfAborted();
      }
    }
  };
  /** Edge id列`edgeIds`の道を1本のルートとして評価する。経由地は、回る向きに通る順で送る。 */
  const evaluate = (session: Session, edgeIds: readonly string[]) => {
    const { basis, reversed } = session;
    const waypoints = reversed ? [...basis.waypoints].reverse() : basis.waypoints;
    return ask(session, {
      ...buildGenerateRequest({ ...basis, waypoints, maxRoutes: 1 }),
      spliced_edge_ids: [...edgeIds],
    });
  };
  /** 待つ操作を1つ走らせ、返した値を当てる。途中で編集を終えたら、結果を捨てる。 */
  const run = async (busy: string, work: (session: Session) => Promise<Partial<Session>>) => {
    if (session === null || session.busy !== null) return;
    patch({ busy, error: null });
    const next = await work(session).catch((error: unknown) => ({ error: errorMessage(error, t("failed")) }));
    if (!session.abort.signal.aborted) patch({ ...next, busy: null });
  };

  /** 変更しない今の形を先頭に置き、候補`found`をおすすめの順に並べて、1番目を選ぶ。 */
  const offer = (
    current: Session,
    now: RouteRange,
    found: readonly { name?: string; shape: Shape; range: RouteRange }[],
    whole: boolean,
  ): Partial<Session> => {
    const fastest = Math.min(...found.map(({ range }) => range.route.estimated_duration_seconds));
    const options = [...found]
      .sort((a, b) => a.range.route.cost_seconds - b.range.route.cost_seconds)
      .map(({ name, shape, range }, index): EditOption => {
        const route = { ...range.route, is_fastest: range.route.estimated_duration_seconds === fastest };
        return {
          // 「ルートの候補」の名前（A・B…）と同じ字にすると、編集している元と取り違える。
          name: name ?? t("option", { number: String(index + 1) }),
          now: false,
          shape: { ...shape, current: route, base: shape.base === range.route ? route : shape.base },
          range: { ...range, route },
          section: whole ? route : rangeFiguresAfter(now, route),
          whole,
        };
      });
    const kept: EditOption = {
      name: t("current"),
      now: true,
      shape: shapeOf(current),
      range: now,
      section: whole ? now.route : rangeFigures(now),
      whole,
    };
    return {
      ...CHOOSING_HOW,
      options: [kept, ...options],
      chosenId: options[0].shape.current.id,
      sort: "recommended",
    };
  };

  /** 描いた所を通る今と違う道を、並べる数に届くまで、通らせる点を変えて探す。無ければ、その理由。 */
  const findDetours = async (current: Session, search: DrawnSearch): Promise<Detour[] | string> => {
    const answers: RouteCandidate[] = [];
    let swaps: Detour[] = [];
    let reason: string | undefined;
    for (const request of drawnRequests(current.basis, current.current, search)) {
      const answer = await ask(current, request);
      if (answer.routes.length === 0) reason ??= answer.noCandidatesReason;
      answers.push(...answer.routes);
      swaps = detoursIn(answers, current.current, search).filter((detour) => detour.swaps);
      if (swaps.length >= MAX_DETOURS) break;
    }
    // 今の道を残して寄り道の輪を足すだけの道は、ほかに無いときだけ並べる。
    const detours = swaps.length > 0 ? swaps : detoursIn(answers, current.current, search);
    return detours.length === 0 ? (reason ?? t("noRoute")) : detours.slice(0, MAX_DETOURS);
  };
  const search = (band: RideBand) =>
    run(t("busy.search"), async (current) => {
      const route = current.current;
      const changed = changedStretches(current.base, route).map(({ target }) => target);
      const search = drawnSearchOn(route, band, [...changed, ...waypointsOn(editingRoute ?? route, route)]);
      if (search === null) return { error: t("acrossOrigin") };
      const detours = await findDetours(current, search);
      if (typeof detours === "string") return { error: detours };
      const kms = routeEdgeKms(route);
      // 見比べる範囲は、どの候補の替わる所も入る広さ。寄り道を足すだけの候補では今の側に替わる道が無いので、少なくとも道1本を入れる。
      const start = Math.min(kms.length - 2, ...detours.map(({ from }) => from));
      const end = Math.max(start + 1, ...detours.map(({ to }) => to));
      const made = await Promise.allSettled(
        detours.map(async ({ from, to, edgeIds }) => {
          const answer = await evaluate(current, [
            ...route.edge_ids.slice(0, from),
            ...edgeIds,
            ...route.edge_ids.slice(to),
          ]);
          if (answer.routes[0] === undefined) return [];
          const after = numbered(answer.routes[0]);
          const afterKms = routeEdgeKms(after);
          const range = { route: after, loKm: afterKms[start], hiKm: afterKms[from + edgeIds.length + end - to] };
          return [{ shape: { ...shapeOf(current), current: after }, range }];
        }),
      );
      // 評価できた候補だけを並べる。1本も無ければ、評価の失敗をそのまま知らせる。
      const found = made.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
      if (found.length > 0) return offer(current, { route, loKm: kms[start], hiKm: kms[end] }, found, false);
      const failure = made.find((result) => result.status === "rejected");
      if (failure !== undefined) throw failure.reason;
      return { error: t("failed") };
    });

  /** 今と逆の向きに回る形。直前の変更が向きなら、変える前の形そのもの。作れなければ、その理由。 */
  const turned = async (current: Session): Promise<Shape | string> => {
    const last = current.history.at(-1);
    if (last !== undefined && last.reversed !== current.reversed) return last;
    const { request, placed } = reverseRequest(current.basis, current.current);
    const answer = await ask(current, request);
    const found = answer.routes[0];
    if (found === undefined) return answer.noCandidatesReason ?? t("reverseFailed");
    // 元の形を保つために足した点は、経由地としては見せない。
    const made = numbered({
      ...found,
      waypoint_distances_km: found.waypoint_distances_km.filter((_, i) => placed[i]),
    });
    // 元の向きへ戻ったら、変更した所は編集を始めたルートと比べて数える。
    return {
      base: current.reversed ? (editingRoute ?? made) : made,
      current: made,
      reversed: !current.reversed,
    };
  };
  const reverse = () =>
    run(t("busy.reverse"), async (current) => {
      const shape = await turned(current);
      if (typeof shape === "string") return { error: shape };
      onShowWhole(shape.current.geometry.coordinates);
      const name = shape.reversed ? t("reverse") : t("forward");
      return offer(current, wholeRange(current.current), [{ name, shape, range: wholeRange(shape.current) }], true);
    });
  const restoreDirection = () =>
    run(t("busy.restore"), async (current) => {
      const shape = await turned(current);
      return typeof shape === "string" ? { error: shape } : changedTo(current, shape);
    });

  const base = session?.base ?? null;
  const current = session?.current ?? null;
  const changed = current !== null && editingRoute !== null && !sameRoute(current, editingRoute);
  const edits = useMemo((): readonly RouteEdit[] => {
    if (base === null || current === null || base === current) return NO_EDITS;
    const kms = routeEdgeKms(current);
    const track = routeTrack(current.segments);
    return changedStretches(base, current).map((stretch) => {
      const [startKm, endKm] = [kms[stretch.target.start], kms[stretch.target.end]];
      const edge = endKm - startKm < EDIT_EDGE_KM ? EDIT_EDGE_KM : 0;
      return { startKm, endKm, stretch, path: trackBetween(track, startKm - edge, endKm + edge) };
    });
  }, [base, current]);
  const restore = (index: number) =>
    run(t("busy.restore"), async (session) => {
      const { displayed, target } = edits[index].stretch;
      const answer = await evaluate(session, [
        ...session.current.edge_ids.slice(0, target.start),
        ...session.base.edge_ids.slice(displayed.start, displayed.end),
        ...session.current.edge_ids.slice(target.end),
      ]);
      const found = answer.routes[0];
      if (found === undefined) return { error: answer.noCandidatesReason ?? t("restoreFailed") };
      return changedTo(session, { ...shapeOf(session), current: numbered(found) });
    });

  const options = session?.options ?? null;
  const chosen = options?.find(({ shape }) => shape.current.id === session?.chosenId) ?? null;
  const shownRoute = chosen?.shape.current ?? current;
  const range = useMemo(() => chosen?.range ?? (current === null ? null : wholeRange(current)), [chosen, current]);
  const spots = useMemo(() => (range === null ? NO_SPOTS : weakSpotsOf(range.route, range.loKm, range.hiKm)), [range]);
  const choose = useCallback((routeId: string) => patch({ chosenId: routeId, focus: null }), [patch]);
  const focusOn = useCallback(
    (index: number) => patch(({ focus }) => ({ focus: focus === index ? null : index })),
    [patch],
  );
  const look = useRouteEditLook({
    range,
    options,
    chosen,
    spots,
    edits: options === null ? edits : NO_EDITS,
    drawing: session?.drawing ?? false,
    open: session?.open ?? false,
    focus: session?.focus ?? null,
    onChoose: choose,
    onFocus: focusOn,
  });

  // 候補が並ぶ間と描いている間の「1つ戻す」は、変え方を選ぶ所へ戻る。
  const midway = options !== null || (session?.drawing ?? false);
  const panel: RouteEditPanelProps | null =
    session === null || editingRoute === null || shownRoute === null
      ? null
      : {
          shown: shownRoute,
          from: options === null ? editingRoute : session.current,
          reversed: session.reversed,
          canReverse: session.basis.destination === null,
          spots,
          edits,
          open: session.open,
          onOpen: (open) => patch({ open, focus: null }),
          focus: session.focus,
          onFocus: focusOn,
          options,
          chosen,
          onChoose: choose,
          sort: session.sort,
          onSort: (sort) => patch({ sort }),
          onTake: () => {
            if (chosen !== null) patch(changedTo(session, chosen.shape));
          },
          onDraw: () => patch({ ...CHOOSING_HOW, drawing: true }),
          onReverse: () => void reverse(),
          onRestore: (index) => void restore(index),
          onRestoreDirection: () => void restoreDirection(),
          onUndo: () =>
            patch({
              ...CHOOSING_HOW,
              ...(midway ? {} : { ...session.history.at(-1), history: session.history.slice(0, -1) }),
            }),
          onReset: () => patch({ ...CHOOSING_HOW, ...session.history[0], history: [] }),
          canUndo: session.busy === null && (midway || session.history.length > 0),
          changeCount: session.history.length,
          changed,
          onApply: () => {
            const existing = routes.find((route) => sameRoute(route, session.current));
            onApplied(existing ? { existingRoute: existing } : { created: session.current, originId: session.routeId });
            setSession(null);
          },
          onCancel: () => setSession(null),
          busy: session.busy,
          error: session.error,
        };

  return {
    editingRoute,
    shownRoute,
    canStart: generatedInput !== null && hasSelectedRoute,
    start: (routeId) => {
      const route = routes.find(({ id }) => id === routeId);
      if (generatedInput === null || route === undefined) return;
      setSession({
        ...CHOOSING_HOW,
        basis: generatedInput,
        routeId,
        base: route,
        current: route,
        reversed: false,
        history: [],
        sort: "recommended",
        open: false,
        busy: null,
        abort: new AbortController(),
      });
    },
    look,
    draw: {
      drawing: session?.drawing ?? false,
      band: session?.band ?? null,
      drawn: (band) => {
        patch({ band, drawing: false });
        void search(band);
      },
      end: () => patch({ drawing: false }),
    },
    panel,
  };
}
