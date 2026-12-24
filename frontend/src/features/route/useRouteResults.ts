"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { RouteCandidate, SelectedRouteSegment } from "@/types/route";
import { distanceGoalOf, routeListEntries, type CandidateSort } from "@/features/route/routeTabLabel";

const NO_SELECTION = { routeId: null, reused: false };

/** 合成で作ったルートのidの頭。作った順の番号を足して、同じ生成の中で重ならないようにする。 */
const EDIT_ID_PREFIX = "spliced";

/** 区間の乗り換えで作ったルート。元にしたルートとは別の1本で、元を上書きしない。 */
export interface EditedRoute {
  route: RouteCandidate;
  /** 元にしたルートのid（生成した候補か、先に作った編集）。 */
  originId: string;
  /** 作った順の番号（1から）。画面の名前「組み合わせN」に使う。 */
  number: number;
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
 * 生成と区間の乗り換えが結果を入れ、「ルートの候補」の部品と地図が読む。
 */
export function useRouteResults(told: RouteResultsEvents) {
  const [generated, setGenerated] = useState<RouteCandidate[]>([]);
  // 作った順。生成し直す・消すと一緒に消える（編集は元にした生成に結びつく）。
  const [edits, setEdits] = useState<EditedRoute[]>([]);
  // 次に作るルートの番号。足すときに選ぶidを同じ操作の中で決めるため、一覧の長さでなくここから振る（一覧と一緒に1へ戻す）。
  const nextEditNumber = useRef(1);
  // 選んだルートと、乗り換えで作った経路が既にあるこのルートと同じ道だったために選んだのか。どの操作で選び直しても外れる。
  const [selection, setSelection] = useState<{ routeId: string | null; reused: boolean }>(NO_SELECTION);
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
    if (next === segmentNow.current) return;
    segmentNow.current = next;
    setSelectedRouteSegment(next);
    latestTold.current.onSegmentChange();
  }, []);
  // 選んだルートの全体へ地図を収めるのは、生成した・カードを押した・乗り換えで作った・元のルートへ戻ったとき（地図の線を押して
  // 選んだときは、利用者がもうその範囲を見ているので収めない）。生成した・カードを押したときは、今より寄ってでも全体を見えている所
  // いっぱいに出す（`fill`。結果を見に行く操作なので、小さく出したままにしない）。乗り換えで作った・元のルートへ戻ったときは
  // 寄らない（入れ替え先へ寄せた倍率を崩さない）。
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
  // おすすめの順が1kmあたりの費用で比べたものか（距離の目標がある生成はそう、無い生成は費用の合計。backend の
  // `domain/route_search.py: candidate_order`）。
  const [ordersPerKm, setOrdersPerKm] = useState(false);
  const segmentOnMap = useMemo(
    () => ({ outside: segmentOutsideMap, onShow: () => latestTold.current.onShowSegment() }),
    [segmentOutsideMap],
  );

  /** 生成の結果で一覧を入れ替える。最初に選ぶのは受け取った並びの先頭（探索の考え方でいちばん良い候補。最速の印の1本とは限らない）。
   * `requestedKm`は生成に使った距離の目標。 */
  const replaceWithGenerated = useCallback(
    (generated: RouteCandidate[], requestedKm: number | null = null) => {
      setGenerated(generated);
      setSort("recommended");
      setDistanceGoalKm(distanceGoalOf(generated, requestedKm));
      setOrdersPerKm(requestedKm !== null);
      setEdits([]);
      nextEditNumber.current = 1;
      setSelection({ routeId: generated[0]?.id ?? null, reused: false });
      if (generated[0]) showOnMap(generated[0], true);
      // 候補が入れ替わると、押していた区間も意味を失う。
      selectSegment(null);
    },
    [selectSegment, showOnMap],
  );

  // 選び直すと、押していた区間は外す。地図は動かさない（収めるのは`focusRoute`か`selectAndFocus`が頼む）。
  const select = useCallback(
    (routeId: string, reused: boolean) => {
      selectSegment(null);
      setSelection({ routeId, reused });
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

  /** 区間の乗り換えで作ったルートを足して選ぶ。idは画面が振る（backendは同じ値を毎回返す）。 */
  const addEdit = useCallback(
    (route: RouteCandidate, originId: string) => {
      const number = nextEditNumber.current++;
      const id = `${EDIT_ID_PREFIX}-${number}`;
      const added = { ...route, id };
      setEdits((current) => [...current, { route: added, originId, number }]);
      selectAndFocus(added, false);
    },
    [selectAndFocus],
  );

  /** 候補・選択を消す。 */
  const clear = useCallback(() => replaceWithGenerated([]), [replaceWithGenerated]);

  /** ルートを選ぶ（候補のカード・地図の候補の線）。地図は動かさない。 */
  const selectRoute = useCallback((routeId: string) => select(routeId, false), [select]);

  /** ルートを選び、その全体へ地図を収める。 */
  const showRoute = useCallback((route: RouteCandidate) => selectAndFocus(route, false), [selectAndFocus]);

  /** 乗り換えで作った経路が既にある候補と同じ道だったので、足さずにその候補を選んで収める。 */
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
  const selectedEdit = useMemo(() => {
    const edit = edits.find((item) => item.route.id === selectedRouteId);
    return edit ? { ...edit, origin: routes.find((route) => route.id === edit.originId) ?? null } : null;
  }, [edits, routes, selectedRouteId]);

  return {
    /** 生成した候補と編集で作ったルートの全部（どちらも選べ、乗り換えの相手にもなる）。 */
    routes,
    /** 候補が1本でもあるか。 */
    hasRoutes: routes.length > 0,
    generated,
    edits,
    /** 一覧の並び・群・名前（`routeListEntries`）。 */
    entries,
    /** 生成した候補の並べ方と、変える手続き。 */
    sort,
    setSort,
    /** 距離で並べるときの基準（周回で頼んだ距離。null なら短い順）。 */
    distanceGoalKm,
    /** おすすめの順が1kmあたりの費用で比べたものか（偽なら費用の合計）。 */
    ordersPerKm,
    /** そのルートを指す名前。カード・地図の札・「元のルートとの違い」が同じ名前を出す。 */
    nameOf,
    selectedRouteId,
    /** 選んだ候補が、乗り換えで作った経路と同じ道だったために選んだものならそのid。 */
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
    /** 地図が、押した区間が見えている所の外にあるかを知らせる口。 */
    setSegmentOutsideMap,
    /** 区間の詳しくの「区間へ移動」へ渡す値。 */
    segmentOnMap,
    replaceWithGenerated,
    addEdit,
    clear,
    selectRoute,
    showRoute,
    focusRoute,
    selectReused,
  };
}

export type RouteResults = ReturnType<typeof useRouteResults>;
