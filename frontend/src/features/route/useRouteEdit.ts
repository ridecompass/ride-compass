"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";

import { buildGenerateRequest, mapMark, type GenerationInput } from "@/features/route/generationRequest";
import { generateRoutes } from "@/features/route/routeApi";
import type { RouteFigures } from "@/features/route/routeFigures";
import type { RouteRange } from "@/features/route/routeOverlay";
import type { CandidateSort } from "@/features/route/routeTabLabel";
import { useRouteEditLook } from "@/features/route/useRouteEditLook";
import { errorMessage } from "@/lib/apiError";
import type { RouteEditLook } from "@/lib/mapDisplay/routeEditLook";
import { thinnedBandPath } from "@/lib/rideBand";
import type { HardSpot, RideBand, RoadSpan, RouteCandidate, RouteChange } from "@/types/route";

/** 1回に並べる候補の数。 */
const MAX_OPTIONS = 3;
/** 逆回りで、今のルートの全体に沿って引く走りたい所の幅（m）。 */
const REVERSE_BAND_WIDTH_M = 300;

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
  /** 今のルートとの、道の対応。 */
  readonly spans: readonly RoadSpan[];
  /** ルート全体が変わる候補（逆回り）か。 */
  readonly whole: boolean;
}

/** 変更した所1つ（道のりは編集中のルートの上のkm）。 */
export interface RouteEdit {
  readonly startKm: number;
  readonly endKm: number;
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

const NO_EDITS: readonly RouteEdit[] = [];
const NO_SPOTS: readonly HardSpot[] = [];

export interface RouteEditPanelProps {
  /** 見せているルートと、比べる相手（候補が並ぶ間は変更する前、ほかは編集を始めたルート）。 */
  readonly shown: RouteCandidate;
  readonly from: RouteCandidate;
  readonly reversed: boolean;
  readonly canReverse: boolean;
  readonly spots: readonly HardSpot[];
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

const wholeKm = (route: RouteCandidate) => route.point_distances_m[route.point_distances_m.length - 1] / 1000;

const figuresOf = ({ burden_seconds, ...figures }: NonNullable<RouteCandidate["edit"]>["before"]): RouteFigures => ({
  ...figures,
  penalty: { burden_seconds },
});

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

  /** 今の形に変更`change`をしたルートを、生成の口に頼む。経由地は、変えたあとのルートが回る向きに通る順で送る。 */
  const ask = async ({ basis, base, current, abort }: Session, reversed: boolean, change: RouteChange) => {
    const answer = await generateRoutes(
      {
        ...buildGenerateRequest({
          ...basis,
          waypoints: reversed ? [...basis.waypoints].reverse() : basis.waypoints,
          maxRoutes: MAX_OPTIONS,
        }),
        edit: { edge_ids: current.edge_ids, base_edge_ids: base.edge_ids, change },
      },
      undefined,
      abort.signal,
    );
    const made = answer.routes.map(numbered);
    return made.length > 0 ? made : (answer.noCandidatesReason ?? t("failed"));
  };
  /** 待つ操作を1つ走らせ、返した値を当てる。途中で編集を終えたら、結果を捨てる。 */
  const run = async (busy: string, work: (session: Session) => Promise<Partial<Session>>) => {
    if (session === null || session.busy !== null) return;
    patch({ busy, error: null });
    const next = await work(session).catch((error: unknown) => ({ error: errorMessage(error, t("failed")) }));
    if (!session.abort.signal.aborted) patch({ ...next, busy: null });
  };

  /** 変更しない今の形を先頭に置いて、候補の形`found`を返った順に並べ、1番目を選ぶ。 */
  const offer = (
    current: Session,
    found: readonly { name: string; shape: Shape }[],
    whole: boolean,
  ): Partial<Session> => {
    const options = found.flatMap(({ name, shape }): EditOption[] => {
      const { edit } = shape.current;
      if (!edit) return [];
      const [loKm, hiKm] = [edit.spans[0].after[0], edit.spans[edit.spans.length - 1].after[1]];
      const range = { route: shape.current, loKm, hiKm };
      return [{ name, now: false, shape, range, section: figuresOf(edit.after), spans: edit.spans, whole }];
    });
    const { spans, before } = found[0].shape.current.edit!;
    const kms = spans.flatMap((span) => span.before);
    const [loKm, hiKm] = [Math.min(...kms), Math.max(...kms)];
    const kept: EditOption = {
      name: t("current"),
      now: true,
      shape: shapeOf(current),
      range: { route: current.current, loKm, hiKm },
      section: figuresOf(before),
      spans: [{ same: true, before: [loKm, hiKm], after: [loKm, hiKm] }],
      whole,
    };
    return { ...CHOOSING_HOW, options: [kept, ...options], chosenId: options[0].shape.current.id, sort: "recommended" };
  };

  const search = (band: RideBand) =>
    run(t("busy.search"), async (current) => {
      const made = await ask(current, current.reversed, { kind: "draw", band: mapMark(band) });
      if (typeof made === "string") return { error: made };
      // 「ルートの候補」の名前（A・B…）と同じ字にすると、編集している元と取り違える。
      const named = made.map((route, i) => ({
        name: t("option", { number: String(i + 1) }),
        shape: { ...shapeOf(current), current: route },
      }));
      return offer(current, named, false);
    });

  /** 今と逆の向きに回る形。直前の変更が向きなら、変える前の形そのもの。作れなければ、その理由。 */
  const turned = async (current: Session): Promise<Shape | string> => {
    const last = current.history.at(-1);
    if (last !== undefined && last.reversed !== current.reversed) return last;
    const reversed = !current.reversed;
    const line = current.current.geometry.coordinates.map(([longitude, latitude]) => ({ longitude, latitude }));
    const band = mapMark({ path: thinnedBandPath(line.reverse()), widthM: REVERSE_BAND_WIDTH_M });
    // 元の向きへ戻ったら、変更した所は編集を始めたルートと比べて数える。
    const base = reversed ? current.base : (editingRoute ?? current.base);
    const made = await ask({ ...current, base }, reversed, { kind: "reverse", band });
    return typeof made === "string" ? made : { base: reversed ? made[0] : base, current: made[0], reversed };
  };
  const reverse = () =>
    run(t("busy.reverse"), async (current) => {
      const shape = await turned(current);
      if (typeof shape === "string") return { error: shape };
      if (current.history.includes(shape)) return changedTo(current, shape);
      onShowWhole(shape.current.geometry.coordinates);
      return offer(current, [{ name: shape.reversed ? t("reverse") : t("forward"), shape }], true);
    });
  const restoreDirection = () =>
    run(t("busy.restore"), async (current) => {
      const shape = await turned(current);
      return typeof shape === "string" ? { error: shape } : changedTo(current, shape);
    });
  const restore = (index: number) =>
    run(t("busy.restore"), async (current) => {
      const made = await ask(current, current.reversed, { kind: "restore", index });
      return typeof made === "string" ? { error: made } : changedTo(current, { ...shapeOf(current), current: made[0] });
    });

  const base = session?.base ?? null;
  const current = session?.current ?? null;
  const changed = current !== null && editingRoute !== null && !sameRoute(current, editingRoute);
  const edits = useMemo(
    () =>
      base === current || !current?.edit
        ? NO_EDITS
        : current.edit.changes.map(({ after: [startKm, endKm] }): RouteEdit => ({ startKm, endKm })),
    [base, current],
  );

  const options = session?.options ?? null;
  const chosen = options?.find(({ shape }) => shape.current.id === session?.chosenId) ?? null;
  const shownRoute = chosen?.shape.current ?? current;
  const range = useMemo(
    () => chosen?.range ?? (current === null ? null : { route: current, loKm: 0, hiKm: wholeKm(current) }),
    [chosen, current],
  );
  const spots = useMemo(
    () => range?.route.hard_spots.filter((spot) => spot.start_km < range.hiKm && spot.end_km > range.loKm) ?? NO_SPOTS,
    [range],
  );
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
