"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";

import { buildGenerateRequest, mapMark, type GenerationInput } from "@/features/route/generationRequest";
import { generateRoutes } from "@/features/route/routeApi";
import type { RouteFigures } from "@/features/route/routeEditDiff";
import type { RouteRange } from "@/features/route/routeOverlay";
import type { CandidateSort } from "@/features/route/routeTabLabel";
import { isDrawnRoad } from "@/features/route/usePointPlacement";
import { ringPath } from "@/features/route/useRouteMarks";
import { errorMessage } from "@/lib/apiError";
import { bandListEdits, thinnedBandPath } from "@/lib/rideBand";
import { kmsAtPoint, pointAtKm, routeTrack } from "@/lib/routeDistance";
import type { Coordinates, HardSpot, RideBand, RoadSpan, RouteCandidate, RouteChange } from "@/types/route";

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

/** 変更の候補1つ。並びの1番目は、変更しない今の形。 */
export interface EditOption {
  readonly name: string;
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

/** 道指定で地図にする操作（進む順）: 範囲の端を置く・通りたい道を描く。 */
const STEPS = ["origin", "destination", "draw"] as const;
type Step = (typeof STEPS)[number];
/** 端をまだ置いていない間に、置く所の例として旗を出す所。置いてある端（無ければルートの始まり）からルートの終わりまでの割合。 */
const HINT_SHARES = { origin: 0.03, destination: 1 / 3 };

/** 地図に置いたもの。 */
interface Placed {
  /** 始点・終点の、今のルートの始まりからの道のり（km）。走る順で、置いていない端は並ばない。 */
  readonly ends: readonly number[];
  /** 範囲の中で必ず通る地点（通る順）。 */
  readonly waypoints: readonly Coordinates[];
  /** 範囲の中に描いた、走りたい所。 */
  readonly bands: readonly RideBand[];
}
const NOTHING_PLACED: Placed = { ends: [], waypoints: [], bands: [] };

/** 頼んだ変更に当たる道が無いと、生成の口が答えたこと。 */
class NoCandidates extends Error {}

interface Session {
  readonly basis: GenerationInput;
  /** 編集を始めたルートのid。 */
  readonly routeId: string;
  /** 編集を始めた形から今の形までを、変えた順に。 */
  readonly shapes: readonly Shape[];
  readonly step: Step;
  /** 地図に置いたものを、何も置いていない始めから今までに直した順に。 */
  readonly placed: readonly Placed[];
  readonly options: readonly EditOption[] | null;
  /** 選んでいる候補のルートのid。 */
  readonly chosenId: string | null;
  readonly sort: CandidateSort;
  /** 囲んでいる所の番号。難所の並びの続きに、変更した所を数える。 */
  readonly focus: readonly number[];
  /** スマホの板を開いているか。 */
  readonly open: boolean;
  /** 待っている操作の知らせ。待っていなければnull。 */
  readonly busy: string | null;
  readonly error: string | null;
  /** 描いた線を通る道が無いと断られたか（通信の失敗や混雑では立てない）。 */
  readonly refused: boolean;
  readonly abort: AbortController;
}

/** `origins`のどれかから`destinations`のどれかへ走る、一番短い範囲。走る順に並ぶ組が無ければ無い。同じ道を2度通る所では、どちらを始点に
 * 置いたかで行きと帰りが分かれる。 */
const sectionBetween = (origins: readonly number[], destinations: readonly number[]) =>
  origins
    .flatMap((origin) => destinations.map((destination) => [origin, destination]))
    .filter(([origin, destination]) => origin < destination)
    .sort((a, b) => a[1] - a[0] - (b[1] - b[0]))
    .at(0);

/** 候補を並べる前の、変え方を選ぶ状態。 */
const CHOOSING_HOW = {
  step: "origin",
  placed: [NOTHING_PLACED],
  options: null,
  chosenId: null,
  focus: [],
  error: null,
  refused: false,
} as const;

/** 探している途中も候補選びもやめて、`placed`まで置いた所へ戻す（`abort`を替えると、前の頼みが止まる）。次の操作は、まだ置いていない端か、描くこと。 */
const picking = (placed: Session["placed"]) => ({
  ...CHOOSING_HOW,
  placed,
  step: STEPS[placed.at(-1)!.ends.length],
  busy: null,
  abort: new AbortController(),
});

const NO_EDITS: readonly RoadSpan[] = [];

const sameRoute = (a: RouteCandidate, b: RouteCandidate) =>
  a.edge_ids.length === b.edge_ids.length && a.edge_ids.every((id, i) => id === b.edge_ids[i]);

const wholeKm = (route: RouteCandidate) => route.point_distances_m[route.point_distances_m.length - 1] / 1000;

let made = 0;
/** 生成の口は毎回同じidを返すので、候補の中で重ならないidを振る。 */
const numbered = (route: RouteCandidate): RouteCandidate => ({ ...route, id: `edit-option-${++made}` });

/** 難所`spots`の番号のうち、範囲`from`〜`to`（km）に掛かるもの。門・柵等の1か所は、範囲の終わりにあるものまで数える。 */
export const spotsWithin = (spots: readonly HardSpot[], [from, to]: readonly [number, number]) =>
  spots.flatMap(({ start_km, end_km }, i) => (end_km > from && (start_km < to || end_km <= to) ? [i] : []));

/** 次の形にして、前の形を「1つ戻す」で戻れるようにする。 */
const changedTo = ({ shapes }: Session, shape: Shape) => ({ ...CHOOSING_HOW, shapes: [...shapes, shape] });

/**
 * ルート編集: 選んだ1本を、変え方（道指定・逆回り）を選ぶ → 候補が並ぶ → 1つ選んで変更する、の流れで直す。候補はどれも生成の口が
 * 作って評価したルート全体1本。作り直した候補（`generatedInput`）に替わったら終わる。
 */
export function useRouteEdit({
  routes,
  generatedInput,
  onApplied,
  onShowPath,
  onStart,
}: {
  routes: RouteCandidate[];
  generatedInput: GenerationInput | null;
  /** 確定した。`origin`は元にしたルート（編集を始めた時の形）で、既にある候補と同じ道になったときは、その候補を渡してnull。 */
  onApplied: (route: RouteCandidate, origin: RouteCandidate | null) => void;
  /** 線を地図の見えている所に入れるよう頼む。ルート全体が変わる候補を出したときと、板で所を選んだときに呼ぶ。 */
  onShowPath: (path: readonly GeoJSON.Position[]) => void;
  /** 編集を始めた。 */
  onStart: () => void;
}) {
  const t = useTranslations("route.edit");
  const [stored, setSession] = useState<Session | null>(null);
  const [taskHost, setTaskHost] = useState<HTMLElement | null>(null);
  const refusal =
    generatedInput === null
      ? t("refusal.noConditions")
      : generatedInput.waypoints.some(isDrawnRoad)
        ? t("refusal.roadWaypoint")
        : null;
  // 元のルートは、編集を始めた時の形のまま持つ（続きの検索が同じidの軽いルートに差し替えても、見比べる元は変えない）。
  const editingRoute =
    stored?.basis === generatedInput && routes.some(({ id }) => id === stored?.routeId)
      ? (stored?.shapes[0].current ?? null)
      : null;
  const session = editingRoute === null ? null : stored;
  const now = session?.shapes.at(-1) ?? null;
  const abort = session?.abort;
  useEffect(() => () => abort?.abort(), [abort]);
  const patch = useCallback((next: Partial<Session> | ((current: Session) => Partial<Session>)) => {
    setSession((current) =>
      current === null ? null : { ...current, ...(typeof next === "function" ? next(current) : next) },
    );
  }, []);

  /** ルート`current`に変更`change`をしたルートを、生成の口に頼む。経由地は、変えたあとのルートが回る向き（`reversed`）に通る順で送る。
   * 目標距離は、編集を始めたルートが1kmあたりで並んでいたときだけ送り、変えたルートを同じ物差しで並べさせる。無ければ理由を投げる。 */
  const ask = async ({ basis, abort, shapes }: Session, { base, current, reversed }: Shape, change: RouteChange) => {
    const { routes: found, noCandidatesReason } = await generateRoutes(
      {
        ...buildGenerateRequest({
          ...basis,
          distanceKm: shapes[0].base.order.per_km ? basis.distanceKm : null,
          waypoints: reversed ? [...basis.waypoints].reverse() : basis.waypoints,
          maxRoutes: MAX_OPTIONS,
        }),
        edit: { edge_ids: current.edge_ids, base_edge_ids: base.edge_ids, change },
      },
      undefined,
      abort.signal,
    );
    if (found.length === 0) throw new NoCandidates(noCandidatesReason ?? t("failed"));
    return found.map(numbered);
  };
  /** 待つ操作を1つ走らせ、返した値を当てる。途中で編集を終えたら、結果を捨てる。`from`は始めるときの状態（省けば、置いた範囲と描いた線を消した今）。 */
  const run = async (
    busy: string,
    work: (session: Session, now: Shape) => Promise<Partial<Session>>,
    from: Session | null = session && { ...session, ...CHOOSING_HOW },
  ) => {
    if (from === null || now === null || from.busy !== null) return;
    patch({ ...from, busy, error: null, refused: false });
    const next = await work(from, now).catch((error: unknown) => ({ error: errorMessage(error, t("failed")) }));
    if (!from.abort.signal.aborted) patch({ ...next, busy: null });
  };

  /** 変更しない今の形を先頭に置いて、候補の形`found`を返った順に並べ、1番目を選ぶ。 */
  const offer = (now: Shape, found: readonly { name: string; shape: Shape }[]): Partial<Session> => {
    const [{ shape: first }] = found;
    const { spans, before } = first.current.edit!;
    const kms = spans.flatMap((span) => span.before);
    const kept: [number, number] = [Math.min(...kms), Math.max(...kms)];
    const unchanged = { spans: [{ same: true, before: kept, after: kept }], after: before };
    const options = [{ name: t("current"), shape: now }, ...found].map(({ name, shape }, i): EditOption => {
      const { spans, after } = i === 0 ? unchanged : shape.current.edit!;
      const { burden_seconds, ...figures } = after;
      const range = { route: shape.current, loKm: spans[0].after[0], hiKm: spans[spans.length - 1].after[1] };
      const whole = first.reversed !== now.reversed;
      return { name, shape, range, section: { ...figures, penalty: { burden_seconds } }, spans, whole };
    });
    return { options, chosenId: options[1].shape.current.id, sort: "recommended", focus: [] };
  };

  /** 始点から終点までを、経由地を通り、描いた線の近くを走る道に替える候補を探す。どちらも無ければ、今と違う道を探す。 */
  const search = () => {
    const { ends, waypoints, bands } = session!.placed.at(-1)!;
    const work = async (session: Session, now: Shape): Promise<Partial<Session>> => {
      const change: RouteChange = {
        kind: "section",
        start_km: ends[0],
        stop_km: ends[1],
        waypoints: [...waypoints],
        bands: bands.map(mapMark),
      };
      let made: Awaited<ReturnType<typeof ask>>;
      try {
        made = await ask(session, now, change);
      } catch (error) {
        if (error instanceof NoCandidates) return { error: error.message, refused: true };
        throw error;
      }
      // 「ルートの候補」の名前（A・B…）と同じ字にすると、編集している元と取り違える。
      const named = made.map((route, i) => ({
        name: t("option", { number: String(i + 1) }),
        shape: { ...now, current: route },
      }));
      return offer(now, named);
    };
    void run(t("busy.search"), work, session);
  };

  /** 今と逆の向きに回る形。直前の変更が向きなら、変える前の形そのもの。 */
  const turned = async (session: Session, now: Shape): Promise<Shape> => {
    const last = session.shapes.at(-2);
    if (last !== undefined && last.reversed !== now.reversed) return last;
    const reversed = !now.reversed;
    const line = now.current.geometry.coordinates.map(([longitude, latitude]) => ({ longitude, latitude }));
    const band = mapMark({ path: thinnedBandPath(line.reverse()), widthM: REVERSE_BAND_WIDTH_M });
    // 元の向きへ戻ったら、変更した所は編集を始めたルートと比べて数える。
    const base = reversed ? now.base : (editingRoute ?? now.base);
    const [made] = await ask(session, { base, current: now.current, reversed }, { kind: "reverse", band });
    return { base: reversed ? made : base, current: made, reversed };
  };
  /** 向きを変える。`listed`なら候補に並べ、変える前の形へ戻るだけのときと`listed`でないときは、そのまま変える。 */
  const turn = (listed: boolean) =>
    run(t(listed ? "busy.reverse" : "busy.restore"), async (session, now) => {
      const shape = await turned(session, now);
      if (!listed || session.shapes.includes(shape)) return changedTo(session, shape);
      onShowPath(shape.current.geometry.coordinates);
      return offer(now, [{ name: t(shape.reversed ? "reverse" : "forward"), shape }]);
    });
  const restore = (index: number) =>
    run(t("busy.restore"), async (session, now) => {
      const [made] = await ask(session, now, { kind: "restore", index });
      return changedTo(session, { ...now, current: made });
    });

  const current = now?.current ?? null;
  const changed = current !== null && editingRoute !== null && !sameRoute(current, editingRoute);
  /** 変更した所（道のりは`after`が編集中のルートの上のkm）。 */
  const edits = now?.base === current ? NO_EDITS : (current?.edit?.changes ?? NO_EDITS);

  const options = session?.options ?? null;
  const looking = session !== null && (session.busy !== null || options !== null);
  const placed = session?.placed.at(-1) ?? NOTHING_PLACED;
  const { ends } = placed;
  // 候補が並ぶ間は、範囲の中に置いたものを見せない。
  const { waypoints, bands } = options === null ? placed : NOTHING_PLACED;
  const step = looking || session === null ? null : session.step;
  const chosen = options?.find(({ shape }) => shape.current.id === session?.chosenId) ?? null;
  const shownRoute = chosen?.shape.current ?? current;
  const range = useMemo(() => {
    if (chosen !== null || current === null) return chosen?.range ?? null;
    const [loKm, hiKm] = ends.length === 2 ? ends : [0, wholeKm(current)];
    return { route: current, loKm, hiKm };
  }, [chosen, current, ends]);
  const spots = useMemo(() => {
    const all = shownRoute?.hard_spots ?? [];
    return chosen === null ? all : spotsWithin(all, [chosen.range.loKm, chosen.range.hiKm]).map((i) => all[i]);
  }, [shownRoute, chosen]);
  const choose = useCallback((routeId: string) => patch({ chosenId: routeId, focus: [] }), [patch]);
  const focusOn = useCallback(
    (index: number) => patch(({ focus }) => ({ focus: focus.length === 1 && focus[0] === index ? [] : [index] })),
    [patch],
  );
  const track = useMemo(() => (current === null ? [] : routeTrack(current.segments)), [current]);
  /** 板で選んだ所をまとめて囲み、全部が見えるようにする。囲んでいる所をもう一度選ぶと外す。 */
  const point = (indexes: readonly number[]) => {
    if (indexes.join() === session?.focus.join()) return patch({ focus: [] });
    const kms = [
      ...spots.map(({ start_km, end_km }) => [start_km, end_km] as const),
      ...edits.map(({ after }) => after),
    ];
    patch({ focus: indexes });
    onShowPath(indexes.flatMap((i) => ringPath(track, kms[i])));
  };
  /** 置いたものを`change`のとおり直し、次の操作へ進む。引いて動かした（`moved`）ときは、両方の端が置いてあれば、選んでいる操作を
   * 変えない（続けて別のものも動かせる）。 */
  const place = (change: (now: Placed) => Partial<Placed>, moved = false) =>
    patch(({ placed, step }) => {
      const now = placed.at(-1)!;
      const next = picking([...placed, { ...now, ...change(now) }]);
      return moved && next.step === "draw" ? { ...next, step } : next;
    });
  /** `index`番目の端（始点・終点）を地点`at`に置いた、始点・終点の並び。 */
  const endsWith = (index: number, at: Coordinates) => {
    const here = kmsAtPoint(track, at);
    if (ends.length === 0 || (ends.length === 1 && index === 0)) return [here[0]];
    const [longitude, latitude] = pointAtKm(track, ends[1 - index]);
    const there = kmsAtPoint(track, { longitude, latitude });
    const [origins, destinations] = index === 0 ? [here, there] : [there, here];
    return sectionBetween(origins, destinations) ?? sectionBetween(destinations, origins) ?? [ends[1 - index]];
  };
  const hintAt = () => {
    // 1回でも変えたあとは、続けて変えるか確定するかが決まっていないので、始点へ誘わない。
    if (session === null || session.shapes.length > 1 || current === null) return [];
    if (step === null || step === "draw" || STEPS.indexOf(step) !== ends.length) return [];
    const fromKm = ends.at(0) ?? 0;
    const at = pointAtKm(track, fromKm + (wholeKm(current) - fromKm) * HINT_SHARES[step]);
    return [{ role: step, name: t(step), at }];
  };
  const panel =
    session === null || now === null || editingRoute === null || shownRoute === null
      ? null
      : {
          ...session,
          /** 今する操作。候補を探す間と並ぶ間はnull。 */
          step,
          /** 見せているルートと、比べる相手（候補が並ぶ間は変更する前、ほかは編集を始めたルート）。 */
          shown: shownRoute,
          from: options === null ? editingRoute : now.current,
          reversed: now.reversed,
          /** 見せているルートの、見比べる範囲。 */
          range: range!,
          canReverse: session.basis.destination === null,
          spots,
          edits,
          onOpen: (open: boolean) => patch({ open }),
          /** 描く間の、今することの行を描く所を渡す。 */
          onTaskHost: setTaskHost,
          onFocus: focusOn,
          onPoint: point,
          chosen,
          onChoose: choose,
          onSort: (sort: CandidateSort) => patch({ sort }),
          /** 編集中のルートを、選んでいる候補に変える。 */
          onTake: () => {
            if (chosen !== null) patch(changedTo(session, chosen.shape));
          },
          /** 地図にする操作（進む順）。前の端を置くと選べる。 */
          steps: STEPS.map((key, i) => ({
            key,
            disabled: i > ends.length,
            done: key !== step && (key === "draw" ? looking && ends.length === 2 : i < ends.length),
          })),
          /** 操作を選ぶ。候補を探す間と並ぶ間は、置いた所へ戻って選ぶ。 */
          onStep: (next: Step) =>
            patch(({ placed }) => (looking ? { ...picking(placed), step: next } : { step: next })),
          onSearch: search,
          onReverse: () => void turn(true),
          /** 変更した所を1つだけ取り消す（`edits`の並びの番号）。 */
          onRestore: (index: number) => void restore(index),
          onRestoreDirection: () => void turn(false),
          /** 直前の操作を1つ戻す: 候補（探している途中も）・地図に置いたもの・ルートの変更の順。 */
          onUndo: () => {
            const { placed } = session;
            if (looking) patch(picking(placed));
            else if (placed.length > 1) patch(picking(placed.slice(0, -1)));
            else patch({ ...CHOOSING_HOW, shapes: session.shapes.slice(0, -1) });
          },
          onReset: () => patch({ ...CHOOSING_HOW, shapes: session.shapes.slice(0, 1) }),
          canUndo: looking || session.placed.length > 1 || session.shapes.length > 1,
          /** ルートを変えた回数（戻した分は引く）。 */
          changeCount: session.shapes.length - 1,
          changed,
          /** 編集したルートを、ルートの候補に加える。 */
          onApply: () => {
            const existing = routes.find((route) => sameRoute(route, now.current));
            onApplied(existing ?? now.current, existing ? null : editingRoute);
            setSession(null);
          },
          onCancel: () => setSession(null),
        };

  return {
    editingRoute,
    /** 見せているルート（候補が並ぶ間は選んでいる候補、ほかは編集中のルート）。 */
    shownRoute,
    /** 編集を始められない理由（始められればnull）。 */
    refusal,
    start: (routeId: string) => {
      const route = routes.find(({ id }) => id === routeId);
      if (generatedInput === null || refusal !== null || route === undefined) return;
      onStart();
      setSession({
        ...CHOOSING_HOW,
        basis: generatedInput,
        routeId,
        shapes: [{ base: route, current: route, reversed: false }],
        sort: "recommended",
        open: false,
        busy: null,
        abort: new AbortController(),
      });
    },
    /** 道指定で描く操作（`MapView`の`bandEditing`）。 */
    draw: {
      bands,
      drawing: step === "draw",
      refused: session?.refused ?? false,
      ...bandListEdits((next) => place(({ bands }) => ({ bands: next(bands) }))),
      edit: {
        placing: step === "draw" ? null : step,
        taskHost,
        waypoints: {
          places: waypoints,
          onAdd: (at: Coordinates) => place(({ waypoints }) => ({ waypoints: [...waypoints, at] })),
          onMove: (index: number, at: Coordinates) =>
            place(({ waypoints }) => ({ waypoints: waypoints.map((was, i) => (i === index ? at : was)) }), true),
          onRemove: (index: number) =>
            place(({ waypoints }) => ({ waypoints: waypoints.filter((_, i) => i !== index) })),
        },
      },
    },
    /** 地図のルートの線を押したとき。候補が並ぶ間はその候補を選び、始点・終点を選んでいる間は押した所に置く。 */
    onRoutePress: (routeId: string, at: Coordinates) => {
      if (options !== null) choose(routeId);
      else if (step === "origin" || step === "destination") {
        const ends = endsWith(STEPS.indexOf(step), at);
        place(() => ({ ends }));
      }
    },
    /** 地図に置いた始点・終点の旗。候補が並ぶ間も、見比べる範囲の端として残す。 */
    pins: ends.map((km, i) => {
      const role = i === 0 ? "origin" : "destination";
      return {
        role,
        name: t(role),
        at: pointAtKm(track, km),
        /** 引いている旗を、ルートの上に載せる。 */
        snapped: (at: Coordinates) => pointAtKm(track, kmsAtPoint(track, at)[0]),
        onMove: (at: Coordinates) => place(() => ({ ends: endsWith(i, at) }), true),
      } as const;
    }),
    /** 次に置く端の、置く所の例（端を置く番でなければ空）。 */
    hints: hintAt(),
    panel,
  };
}

export type RouteEditView = ReturnType<typeof useRouteEdit>;
export type RouteEditPanelProps = NonNullable<RouteEditView["panel"]>;
