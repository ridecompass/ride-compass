"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { RouteCandidate, SelectedRouteSegment } from "@/types/route";
import type { MoreRoutes } from "@/features/route/routeApi";
import { distanceGoalOf, routeListEntries, type CandidateSort } from "@/features/route/routeTabLabel";

/** 直前の「＋ 追加」で、候補に起きたこと: 新しく足された・軽いルートに替わった。 */
export type CandidateNews = "added" | "renewed";
const NO_NEWS: ReadonlyMap<string, CandidateNews> = new Map();

const NO_SPOTS: readonly number[] = [];
const NO_SELECTION = { routeId: null, reused: false, spots: NO_SPOTS };

/** ルート編集で作ったルート。元にしたルートとは別の1本で、元を上書きしない。 */
export interface EditedRoute {
  route: RouteCandidate;
  /** 元にしたルートのid（生成した候補か、先に作った編集）。 */
  originId: string;
  /** 元にした時のルート。続きの検索で同じidの軽いルートに差し替わっても、違いはこれと比べる。 */
  origin: RouteCandidate;
}

/** 結果の操作が知らせること。地図を寄せるのは呼ぶ側で、ここは操作の中で知らせるだけ。 */
export interface RouteResultsEvents {
  /** 選んだ区間が替わった。 */
  onSegmentChange: () => void;
  /** ルートの線`path`を地図に収める（`fill`なら見えている所いっぱいに）。 */
  onShowRoute: (path: readonly GeoJSON.Position[], fill: boolean) => void;
  /** 選んでいる区間を地図に見せる（「区間へ移動」）。 */
  onShowSegment: () => void;
}

/**
 * 「ルートの候補」の状態: 生成した候補・編集で作ったルート・選んだルート・地図で押した区間。
 * 生成とルート編集が結果を入れ、「ルートの候補」の部品と地図が読む。
 */
export function useRouteResults(told: RouteResultsEvents) {
  const [generated, setGenerated] = useState<RouteCandidate[]>([]);
  // 候補のid→直前の「＋ 追加」で起きたこと。次に押すまで残す。
  const [news, setNews] = useState(NO_NEWS);
  // 作った順。生成し直す・消すと一緒に消える（編集は元にした生成に結びつく）。
  const [edits, setEdits] = useState<EditedRoute[]>([]);
  // 選んだルートと、編集で作った経路が既にあるこのルートと同じ道だったために選んだのかと、囲んでいる難所の番号。後ろの2つは、どの操作で選び直しても外れる。
  const [selection, setSelection] = useState<{ routeId: string | null; reused: boolean; spots: readonly number[] }>(
    NO_SELECTION,
  );
  const selectedRouteId = selection.routeId;
  // 選んでいる区間（地図で押しても、道のりのグラフで選んでも）。中身は地図の区間の小窓が出す。候補を切り替える・
  // 作り直す・消すと外す（別の候補の区間を指したまま残らない）。
  const [selectedRouteSegment, setSelectedRouteSegment] = useState<SelectedRouteSegment | null>(null);
  // 区間の選びは、どこから替えてもこの手続きで替え、替わったら`onSegmentChange`で知らせる（選びに結びつく地図の小窓を、同じ操作の
  // 中で閉じられるように）。続けて替えたときも前の値と比べるので、いまの値を参照でも持つ。
  const segmentNow = useRef<SelectedRouteSegment | null>(null);
  const latestTold = useRef(told);
  useEffect(() => {
    latestTold.current = told;
  });
  const selectSegment = useCallback((next: SelectedRouteSegment | null) => {
    // 囲む難所と選んだ区間は、どちらか片方だけにし、選びを外す操作は両方を外す。
    setSelection((current) => (current.spots === NO_SPOTS ? current : { ...current, spots: NO_SPOTS }));
    if (next === segmentNow.current) return;
    segmentNow.current = next;
    setSelectedRouteSegment(next);
    latestTold.current.onSegmentChange();
  }, []);
  /** 難所を囲む。囲んでいる難所をもう一度選ぶと外す。 */
  const focusedSpots = selection.spots;
  const focusSpot = useCallback(
    (index: number) => {
      selectSegment(null);
      if (!focusedSpots.includes(index)) setSelection((current) => ({ ...current, spots: [index] }));
    },
    [selectSegment, focusedSpots],
  );
  // 選んだルートの全体へ地図を収めるのは、生成した・カードを押した・編集で作った・元のルートへ戻ったとき（地図の線を押して
  // 選んだときは、利用者がもうその範囲を見ているので収めない）。生成した・カードを押したときは、今より寄ってでも全体を見えている所
  // いっぱいに出す（`fill`。結果を見に行く操作なので、小さく出したままにしない）。編集で作った・元のルートへ戻ったときは
  // 寄らない（編集中に見ていた倍率を崩さない）。
  const showOnMap = useCallback(
    (route: RouteCandidate, fill: boolean) => latestTold.current.onShowRoute(route.geometry.coordinates, fill),
    [],
  );
  // 押した区間が地図の見えている所の外にあるか（地図が知らせる）。区間を選んでも地図は動かさず、寄せるのは「区間へ移動」を押したときだけ。
  const [segmentOutsideMap, setSegmentOutsideMap] = useState(false);
  // 生成した候補の並べ方。生成し直すとおすすめの順へ戻す。
  const [sort, setSort] = useState<CandidateSort>("recommended");
  // 距離で並べるときの基準（周回で頼んだ距離。無ければ短い順）。
  const [distanceGoalKm, setDistanceGoalKm] = useState<number | null>(null);
  const segmentOnMap = useMemo(
    () => ({ outside: segmentOutsideMap, onShow: () => latestTold.current.onShowSegment() }),
    [segmentOutsideMap],
  );

  /** 生成の結果で一覧を入れ替える。最初に選ぶのは受け取った並びの先頭（探索の考え方でいちばん良い候補。最速の印の1本とは限らない）。
   * `requestedKm`は生成に使った距離の目標。 */
  const replaceWithGenerated = useCallback(
    (generated: RouteCandidate[], requestedKm: number | null = null) => {
      setGenerated(generated);
      setNews(NO_NEWS);
      setSort("recommended");
      setDistanceGoalKm(distanceGoalOf(generated, requestedKm));
      setEdits([]);
      setSelection({ ...NO_SELECTION, routeId: generated[0]?.id ?? null });
      if (generated[0]) showOnMap(generated[0], true);
      // 候補が入れ替わると、押していた区間も意味を失う。
      selectSegment(null);
    },
    [selectSegment, showOnMap],
  );

  const clearNews = useCallback(() => setNews(NO_NEWS), []);

  // 続きの結果が届いたときの選び（届くのは待った後なので、そのときの値を読む）。
  const selectionNow = useRef(selection);
  useEffect(() => {
    selectionNow.current = selection;
  });

  /** 続きの結果を候補に入れる: 軽くなった候補はその場で差し替え（名前は並びの番号で決まるので変わらない）、新しい候補は後ろに足す。
   * 新しい候補があれば、その先頭を選んで地図に収める。並べ方と編集で作ったルートはそのまま。`holding`（走行中か編集中）なら、
   * 新しい候補を足すだけにし、選んでいるルートも差し替えず、選びと地図を動かさない（案内しているルート・編集しているルートの元を替えない）。 */
  const mergeMore = useCallback(
    ({ routes: added, renewed: found, best }: MoreRoutes, holding: boolean) => {
      const kept = holding ? selectionNow.current.routeId : null;
      const renewed = found.filter((route) => route.id !== kept);
      const replaced = new Map(renewed.map((route) => [route.id, route]));
      setGenerated((current) =>
        [...current.map((route) => replaced.get(route.id) ?? route), ...added].map((route) => ({
          ...route,
          ...Object.fromEntries(Object.entries(best).map(([mark, id]) => [mark, id === route.id])),
        })),
      );
      setNews(
        new Map([
          ...renewed.map((route) => [route.id, "renewed"] as const),
          ...added.map((route) => [route.id, "added"] as const),
        ]),
      );
      if (holding) return;
      if (added.length > 0) {
        setSelection({ ...NO_SELECTION, routeId: added[0].id });
        showOnMap(added[0], true);
      }
      // 候補が差し替わると、押していた区間も意味を失う。
      selectSegment(null);
    },
    [selectSegment, showOnMap],
  );

  // 選び直すと、押していた区間は外す。地図は動かさない（収めるのは`focusRoute`か`selectAndFocus`が頼む）。
  const select = useCallback(
    (routeId: string, reused: boolean) => {
      selectSegment(null);
      setSelection({ ...NO_SELECTION, routeId, reused });
    },
    [selectSegment],
  );

  /** ルート`route`の全体を、今より寄る場合も含めて見えている所いっぱいに収める。 */
  const focusRoute = useCallback((route: RouteCandidate) => showOnMap(route, true), [showOnMap]);

  const selectAndFocus = useCallback(
    (route: RouteCandidate, reused: boolean) => {
      select(route.id, reused);
      showOnMap(route, false);
    },
    [select, showOnMap],
  );

  /** ルート編集で作ったルートを足して選ぶ。idは、ほかのルートと重ならないものを編集の側が振る。 */
  const addEdit = useCallback(
    (route: RouteCandidate, origin: RouteCandidate) => {
      setEdits((current) => [...current, { route, originId: origin.id, origin }]);
      selectAndFocus(route, false);
    },
    [selectAndFocus],
  );

  /** 候補・選択を消す。 */
  const clear = useCallback(() => replaceWithGenerated([]), [replaceWithGenerated]);

  /** ルートを選ぶ（候補のカード・地図の候補の線）。地図は動かさない。 */
  const selectRoute = useCallback((routeId: string) => select(routeId, false), [select]);

  /** ルートを選び、その全体へ地図を収める。 */
  const showRoute = useCallback((route: RouteCandidate) => selectAndFocus(route, false), [selectAndFocus]);

  /** 編集で作った経路が既にある候補と同じ道だったので、足さずにその候補を選んで収める。 */
  const selectReused = useCallback((route: RouteCandidate) => selectAndFocus(route, true), [selectAndFocus]);

  const routes = useMemo(() => [...generated, ...edits.map((edit) => edit.route)], [generated, edits]);
  const entries = useMemo(
    () => routeListEntries(generated, edits, sort, distanceGoalKm),
    [generated, edits, sort, distanceGoalKm],
  );
  const nameOf = useCallback(
    (routeId: string) => entries.find((entry) => entry.route.id === routeId)?.name ?? "",
    [entries],
  );
  const selectedCandidate = routes.find((route) => route.id === selectedRouteId) ?? null;
  const selectedEdit = edits.find((item) => item.route.id === selectedRouteId) ?? null;

  return {
    /** 生成した候補と編集で作ったルートの全部（どちらも選べる）。 */
    routes,
    /** 候補が1本でもあるか。 */
    hasRoutes: routes.length > 0,
    generated,
    news,
    edits,
    /** 一覧の並び・群・名前（`routeListEntries`）。 */
    entries,
    /** 生成した候補の並べ方と、変える手続き。 */
    sort,
    setSort,
    /** 距離で並べるときの基準（周回で頼んだ距離。null なら短い順）。 */
    distanceGoalKm,
    /** そのルートを指す名前。カード・地図の札・編集で作ったルートの元との差が同じ名前を出す。 */
    nameOf,
    selectedRouteId,
    /** 選んだ候補が、編集で作った経路と同じ道だったために選んだものならそのid。 */
    reusedRouteId: selection.reused ? selectedRouteId : null,
    selectedCandidate,
    /** 一覧で選んだ形に出す候補: 選んだ候補、まだ選んでいなければ先頭。候補が無ければ null。 */
    shownCandidate: selectedCandidate ?? routes[0] ?? null,
    /** 選んだルートが編集で作ったものなら、その編集と元のルート。 */
    selectedEdit,
    /** 選んだ候補が区間の内訳を持つか（区間まで確定したか）。 */
    hasDetail: (selectedCandidate?.segments.length ?? 0) > 0,
    selectedRouteSegment,
    selectSegment,
    /** 選んだ候補の、囲んでいる難所の番号（`hard_spots`の並び）。 */
    focusedSpots,
    focusSpot,
    /** 地図が、押した区間が見えている所の外にあるかを知らせる口。 */
    setSegmentOutsideMap,
    /** 区間の詳しくの「区間へ移動」へ渡す値。 */
    segmentOnMap,
    replaceWithGenerated,
    clearNews,
    mergeMore,
    addEdit,
    clear,
    selectRoute,
    showRoute,
    focusRoute,
    selectReused,
  };
}

export type RouteResults = ReturnType<typeof useRouteResults>;
