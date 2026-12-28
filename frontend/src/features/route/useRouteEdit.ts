"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";

import { buildGenerateRequest, mapMark, type GenerationInput } from "@/features/route/generationRequest";
import { generateRoutes } from "@/features/route/routeApi";
import type { RouteFigures } from "@/features/route/routeFigures";
import type { RouteRange } from "@/features/route/routeOverlay";
import type { CandidateSort } from "@/features/route/routeTabLabel";
import { errorMessage } from "@/lib/apiError";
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

const NO_EDITS: readonly RoadSpan[] = [];
const NO_SPOTS: readonly HardSpot[] = [];

const sameRoute = (a: RouteCandidate, b: RouteCandidate) =>
  a.edge_ids.length === b.edge_ids.length && a.edge_ids.every((id, i) => id === b.edge_ids[i]);

const wholeKm = (route: RouteCandidate) => route.point_distances_m[route.point_distances_m.length - 1] / 1000;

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
  /** 確定した。`originId`は元にしたルートで、既にある候補と同じ道になったときは、その候補を渡してnull。 */
  onApplied: (route: RouteCandidate, originId: string | null) => void;
  /** ルート全体が変わる候補を出したときに呼ぶ。 */
  onShowWhole: (path: readonly GeoJSON.Position[]) => void;
}) {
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

  /** 今の形に変更`change`をしたルートを、生成の口に頼む。経由地は、変えたあとのルートが回る向きに通る順で送る。無ければ理由を投げる。 */
  const ask = async ({ basis, base, current, abort }: Session, reversed: boolean, change: RouteChange) => {
    const { routes: found, noCandidatesReason } = await generateRoutes(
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
    if (found.length === 0) throw new Error(noCandidatesReason ?? t("failed"));
    return found.map(numbered);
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
    const first = found[0].shape.current.edit!;
    const kms = first.spans.flatMap((span) => span.before);
    const kept: [number, number] = [Math.min(...kms), Math.max(...kms)];
    const unchanged = { spans: [{ same: true, before: kept, after: kept }], after: first.before };
    const options = [{ name: t("current"), shape: shapeOf(current) }, ...found].map(
      ({ name, shape }, i): EditOption => {
        const { spans, after } = i === 0 ? unchanged : shape.current.edit!;
        const { burden_seconds, ...figures } = after;
        const range = { route: shape.current, loKm: spans[0].after[0], hiKm: spans[spans.length - 1].after[1] };
        return { name, now: i === 0, shape, range, section: { ...figures, penalty: { burden_seconds } }, spans, whole };
      },
    );
    return { ...CHOOSING_HOW, options, chosenId: options[1].shape.current.id, sort: "recommended" };
  };

  const search = (band: RideBand) =>
    run(t("busy.search"), async (current) => {
      const made = await ask(current, current.reversed, { kind: "draw", band: mapMark(band) });
      // 「ルートの候補」の名前（A・B…）と同じ字にすると、編集している元と取り違える。
      const named = made.map((route, i) => ({
        name: t("option", { number: String(i + 1) }),
        shape: { ...shapeOf(current), current: route },
      }));
      return offer(current, named, false);
    });

  /** 今と逆の向きに回る形。直前の変更が向きなら、変える前の形そのもの。 */
  const turned = async (current: Session): Promise<Shape> => {
    const last = current.history.at(-1);
    if (last !== undefined && last.reversed !== current.reversed) return last;
    const reversed = !current.reversed;
    const line = current.current.geometry.coordinates.map(([longitude, latitude]) => ({ longitude, latitude }));
    const band = mapMark({ path: thinnedBandPath(line.reverse()), widthM: REVERSE_BAND_WIDTH_M });
    // 元の向きへ戻ったら、変更した所は編集を始めたルートと比べて数える。
    const base = reversed ? current.base : (editingRoute ?? current.base);
    const [made] = await ask({ ...current, base }, reversed, { kind: "reverse", band });
    return { base: reversed ? made : base, current: made, reversed };
  };
  /** 向きを変える。`listed`なら候補に並べ、変える前の形へ戻るだけのときと`listed`でないときは、そのまま変える。 */
  const turn = (listed: boolean) =>
    run(t(listed ? "busy.reverse" : "busy.restore"), async (current) => {
      const shape = await turned(current);
      if (!listed || current.history.includes(shape)) return changedTo(current, shape);
      onShowWhole(shape.current.geometry.coordinates);
      return offer(current, [{ name: shape.reversed ? t("reverse") : t("forward"), shape }], true);
    });
  const restore = (index: number) =>
    run(t("busy.restore"), async (current) => {
      const [made] = await ask(current, current.reversed, { kind: "restore", index });
      return changedTo(current, { ...shapeOf(current), current: made });
    });

  const base = session?.base ?? null;
  const current = session?.current ?? null;
  const changed = current !== null && editingRoute !== null && !sameRoute(current, editingRoute);
  /** 変更した所（道のりは`after`が編集中のルートの上のkm）。 */
  const edits = base === current ? NO_EDITS : (current?.edit?.changes ?? NO_EDITS);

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
  // 候補が並ぶ間と描いている間の「1つ戻す」は、変え方を選ぶ所へ戻る。
  const midway = options !== null || (session?.drawing ?? false);
  const panel =
    session === null || editingRoute === null || shownRoute === null
      ? null
      : {
          ...session,
          /** 見せているルートと、比べる相手（候補が並ぶ間は変更する前、ほかは編集を始めたルート）。 */
          shown: shownRoute,
          from: options === null ? editingRoute : session.current,
          /** 見せているルートの、見比べる範囲。 */
          range: range!,
          canReverse: session.basis.destination === null,
          spots,
          edits,
          onOpen: (open: boolean) => patch({ open, focus: null }),
          onFocus: focusOn,
          chosen,
          onChoose: choose,
          onSort: (sort: CandidateSort) => patch({ sort }),
          /** 編集中のルートを、選んでいる候補に変える。 */
          onTake: () => {
            if (chosen !== null) patch(changedTo(session, chosen.shape));
          },
          onDraw: () => patch({ ...CHOOSING_HOW, drawing: true }),
          onReverse: () => void turn(true),
          /** 変更した所を1つだけ取り消す（`edits`の並びの番号）。 */
          onRestore: (index: number) => void restore(index),
          onRestoreDirection: () => void turn(false),
          onUndo: () =>
            patch({
              ...CHOOSING_HOW,
              ...(midway ? {} : { ...session.history.at(-1), history: session.history.slice(0, -1) }),
            }),
          onReset: () => patch({ ...CHOOSING_HOW, ...session.history[0], history: [] }),
          /** 「1つ戻す」が押せるか。ルートを変えていなくても、描いている間と候補が並ぶ間は、変え方を選ぶ所へ戻れる。 */
          canUndo: session.busy === null && (midway || session.history.length > 0),
          /** ルートを変えた回数（戻した分は引く）。 */
          changeCount: session.history.length,
          changed,
          /** 編集したルートを、ルートの候補に加える。 */
          onApply: () => {
            const existing = routes.find((route) => sameRoute(route, session.current));
            onApplied(existing ?? session.current, existing ? null : session.routeId);
            setSession(null);
          },
          onCancel: () => setSession(null),
        };

  return {
    editingRoute,
    /** 見せているルート（候補が並ぶ間は選んでいる候補、ほかは編集中のルート）。 */
    shownRoute,
    canStart: generatedInput !== null && hasSelectedRoute,
    start: (routeId: string) => {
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
    /** 道指定で描く操作（`MapView`の`bandEditing`）。1本描くごとに描く間を終えるので、直す帯は残らない。 */
    draw: {
      bands: session?.band ? [session.band] : [],
      drawing: session?.drawing ?? false,
      onDrawn: (band: RideBand) => {
        patch({ band, drawing: false });
        void search(band);
      },
      onFinish: () => patch({ drawing: false }),
      revise: null,
    },
    panel,
  };
}

export type RouteEditView = ReturnType<typeof useRouteEdit>;
export type RouteEditPanelProps = NonNullable<RouteEditView["panel"]>;
