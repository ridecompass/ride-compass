/**
 * 生成の条件（`useGenerationConditions.ts`）の地点（出発地以外）——地図のタップで置く地点の選び（経由地は足すか、何番目を
 * 置き直すか）と、経由地・目的地を動かす・消すこと、出発地・経由地・目的地の通る順の入れ替えと、検索・名前のある点で置いた地点の候補（その位置のままの間だけ）と、周回の間に覚えておく目的地。
 * 地点は保存しない。
 *
 * ここで見ないもの:
 * - 地図で置いた出発地を位置の持ち主が受け取ったあと → `hooks/useLocation.test.ts`
 * - 地図のタップが選んだ地点を置く場面（「ルート設定」の条件が効いている間だけ） → `app/page.map.test.tsx`
 * - 条件を生成へ送る形 → `useRouteGeneration.test.ts`
 *
 * 差し替えたもの: 画面の設定の応答（網の層。届かないまま）。保存はテスト環境の`localStorage`を本物のまま使い、
 * 開き直しは同じ保存の上でフックを描き直して作る。
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { heldReplies, onBackend } from "@/testing/backendServer";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import type { Coordinates, PlaceCandidate, PointTarget } from "@/types/route";

import { useGenerationConditions } from "./useGenerationConditions";

const A: Coordinates = { latitude: 35.1, longitude: 139.1 };
const B: Coordinates = { latitude: 35.2, longitude: 139.2 };
const C: Coordinates = { latitude: 35.3, longitude: 139.3 };
const D: Coordinates = { latitude: 35.4, longitude: 139.4 };
/** 出発地の位置（位置の持ち主が持ち、入れ替えのときに渡す）。 */
const O: Coordinates = { latitude: 35.5, longitude: 139.5 };

function renderConditions(originLocated = true) {
  const onOriginPlace = vi.fn();
  const rendered = renderHook(() => useGenerationConditions({ onOriginPlace, originLocated }));
  return { ...rendered, onOriginPlace };
}

/** 同じ保存の上で開き直す。 */
function reopen(rendered: { unmount: () => void }) {
  rendered.unmount();
  return renderConditions();
}

/** 地点`at`で当たった施設の候補。 */
function candidateAt(at: Coordinates, name: string): PlaceCandidate {
  return { kind: "facility", level: "point", name, area: null, ...at };
}

function point(index: number): Coordinates {
  return { latitude: 35 + index / 100, longitude: 139 };
}

/** 「＋ 経由地」を押してから地図で置くのを、地点ごとに繰り返す。 */
function addWaypoints(result: ReturnType<typeof renderConditions>["result"], points: Coordinates[]) {
  for (const at of points) {
    act(() => result.current.selectPoint({ role: "waypoint", index: null }));
    act(() => result.current.placeAtSelected(at, null));
  }
}

beforeEach(() => {
  window.localStorage.clear();
  onBackend("GET", "/api/cost-axes", heldReplies().reply);
});

describe("地点", () => {
  // 目的地を置くのは周回を外した間なので、既定は周回を外しておく。
  beforeEach(() => window.localStorage.setItem("ridecompass:loop", "false"));

  it("選んだ地点を置き、選んだままにする（続けて置くとその地点を置き直す）", () => {
    const { result } = renderConditions();
    act(() => result.current.selectPoint({ role: "destination" }));

    act(() => result.current.placeAtSelected(A, null));
    act(() => result.current.placeAtSelected(B, null));

    expect(result.current.destination).toEqual(B);
    expect(result.current.selectedPoint).toEqual({ role: "destination" });
  });

  it("目的地へ向かうのに目的地が無い間は、何も選ばなくても目的地を選んでいて、置いたあとも選んだままにする", () => {
    const { result } = renderConditions();

    act(() => result.current.placeAtSelected(A, null));
    act(() => result.current.placeAtSelected(B, null));

    expect(result.current.destination).toEqual(B);
    expect(result.current.selectedPoint).toEqual({ role: "destination" });
  });

  it("出発地が分からない間は、目的地へ向かうのに目的地が無くても、何も選ばずに置くと出発地を置く（位置が取れないときの案内のとおり）", () => {
    const { result, onOriginPlace } = renderConditions(false);

    act(() => result.current.placeAtSelected(A, null));

    expect(onOriginPlace).toHaveBeenCalledExactlyOnceWith(A);
    expect(result.current.destination).toBeNull();
  });

  it("形を目的地へ切り替えると、出発地を選んでいても、目的地が無ければ目的地を選ぶ", () => {
    window.localStorage.setItem("ridecompass:loop", "true");
    const { result } = renderConditions();
    act(() => result.current.selectPoint({ role: "origin" }));

    act(() => result.current.switchShape(false));

    expect(result.current.selectedPoint).toEqual({ role: "destination" });
  });

  it("新しい経由地を選んで置くと足して、足した経由地を選ぶ（次の空の行を足さない）", () => {
    const { result } = renderConditions();
    addWaypoints(result, [A]);
    expect(result.current.selectedPoint).toEqual({ role: "waypoint", index: 0 });

    act(() => result.current.placeAtSelected(B, null));
    expect(result.current.waypoints).toEqual([B]);
  });

  it("生成が受け付ける数に達したら、地図でも検索でもそれ以上は経由地を足さない（開いた候補の一覧から、達した後にも選べる）", () => {
    const max = routeGenerateConfig.max_waypoints;
    const { result } = renderConditions();
    addWaypoints(result, [...Array(max + 1).keys()].map(point));
    act(() => result.current.selectPoint({ role: "waypoint", index: null }));
    act(() => result.current.placeFound("waypoint", candidateAt(A, "寄る店"), null));

    expect(result.current.waypoints).toEqual([...Array(max).keys()].map(point));
    expect(result.current.foundAt(A)).toBeNull();
  });

  it("番号を指した経由地を選ぶと、その経由地を置き直す", () => {
    const { result } = renderConditions();
    addWaypoints(result, [A, B]);

    act(() => result.current.selectPoint({ role: "waypoint", index: 0 }));
    act(() => result.current.placeAtSelected(C, null));

    expect(result.current.waypoints).toEqual([C, B]);
  });

  it("店など名前のある点に置くと、その点の候補として置く（名前はその位置のままの間だけ返す）", () => {
    const { result } = renderConditions();
    const shop = candidateAt(C, "着く店");
    act(() => result.current.selectPoint({ role: "destination" }));

    act(() => result.current.placeAtSelected(C, shop));
    expect(result.current.destination).toEqual(C);
    expect(result.current.foundAt(result.current.destination)).toEqual(shop);

    act(() => result.current.placeAtSelected(point(0), null));
    expect(result.current.foundAt(result.current.destination)).toBeNull();
  });

  it.each([
    // 番号を詰めた後ろの経由地を選んだままにすると、地図のタップが選んでいない経由地を動かす。
    {
      label: "選んだ経由地が消えたら、何も選んでいないときの地点（目的地が無い間は目的地）に戻る",
      selected: 1,
      removed: 1,
      after: { role: "destination" },
    },
    {
      label: "前の経由地が消えたら、選んだ経由地の番号を詰める",
      selected: 2,
      removed: 0,
      after: { role: "waypoint", index: 1 },
    },
    {
      label: "後ろの経由地が消えても、選んだ経由地は変わらない",
      selected: 0,
      removed: 1,
      after: { role: "waypoint", index: 0 },
    },
  ])("$label", ({ selected, removed, after }) => {
    const { result } = renderConditions();
    addWaypoints(result, [A, B, C]);
    act(() => result.current.selectPoint({ role: "waypoint", index: selected }));

    act(() => result.current.removeWaypoint(removed));

    expect(result.current.waypoints).toEqual([A, B, C].toSpliced(removed, 1));
    expect(result.current.selectedPoint).toEqual(after);
  });

  // 生成の入力（`snapshot`）の地点が置いた位置の役割になり（先頭は位置の持ち主へ出発地として渡す）、選んでいた地点は番号・役割が
  // 変わっても同じ地点を選んだままにする（番号のままだと、選んだ行と地図のタップが入れ替わった別の地点を指す）。並びは
  // 出発地O・経由地A・B・C・目的地（置いていれば）。
  it.each([
    {
      label: "動かした経由地を選んでいれば、動かした先を選ぶ",
      destination: null,
      from: 2,
      to: 1,
      selected: { role: "waypoint", index: 1 },
      waypoints: [B, A, C],
      after: { role: "waypoint", index: 0 },
    },
    {
      label: "前へ動かした経由地に追い越されたら、1つ後ろを選ぶ",
      destination: null,
      from: 3,
      to: 1,
      selected: { role: "waypoint", index: 1 },
      waypoints: [C, A, B],
      after: { role: "waypoint", index: 2 },
    },
    {
      label: "後ろへ動かした経由地に追い越されたら、1つ前を選ぶ",
      destination: null,
      from: 1,
      to: 3,
      selected: { role: "waypoint", index: 2 },
      waypoints: [B, C, A],
      after: { role: "waypoint", index: 1 },
    },
    {
      label: "動かした範囲の外の経由地は、同じ番号のまま",
      destination: null,
      from: 1,
      to: 2,
      selected: { role: "waypoint", index: 2 },
      waypoints: [B, A, C],
      after: { role: "waypoint", index: 2 },
    },
    {
      label: "経由地を先頭へ動かすと出発地になり、前の出発地は経由地1になる",
      destination: null,
      from: 2,
      to: 0,
      selected: { role: "waypoint", index: 1 },
      origin: B,
      waypoints: [O, A, C],
      after: { role: "origin" },
    },
    {
      label: "目的地を間へ動かすと経由地になり、最後の経由地が目的地になる",
      destination: D,
      from: 4,
      to: 1,
      selected: { role: "destination" },
      waypoints: [D, A, B],
      placedDestination: C,
      after: { role: "waypoint", index: 0 },
    },
    {
      label: "置いていない目的地の席へ経由地を動かすと、目的地になる",
      destination: null,
      from: 1,
      to: 4,
      selected: { role: "waypoint", index: 0 },
      waypoints: [B, C],
      placedDestination: A,
      after: { role: "destination" },
    },
  ] satisfies {
    label: string;
    destination: Coordinates | null;
    from: number;
    to: number;
    selected: PointTarget;
    origin?: Coordinates;
    waypoints: Coordinates[];
    placedDestination?: Coordinates;
    after: PointTarget;
  }[])(
    "通る順を入れ替える: $label",
    ({ destination, from, to, selected, origin, waypoints, placedDestination, after }) => {
      const { result, onOriginPlace } = renderConditions();
      addWaypoints(result, [A, B, C]);
      if (destination !== null) act(() => result.current.setDestination(destination));
      act(() => result.current.selectPoint(selected));

      act(() => result.current.reorderPoints(from, to, O));

      expect(result.current.snapshot.waypoints).toEqual(waypoints);
      expect(result.current.snapshot.destination).toEqual(placedDestination ?? destination);
      if (origin === undefined) expect(onOriginPlace).not.toHaveBeenCalled();
      else expect(onOriginPlace).toHaveBeenCalledExactlyOnceWith(origin);
      expect(result.current.selectedPoint).toEqual(after);
    },
  );

  it("周回の間は目的地を並びに入れず、出発地を動かすと、次の地点が出発地になり、覚えている目的地はそのまま残す", () => {
    const { result, onOriginPlace } = renderConditions();
    act(() => result.current.setDestination(D));
    act(() => result.current.setLoop(true));
    addWaypoints(result, [A, B]);
    act(() => result.current.selectPoint({ role: "origin" }));

    act(() => result.current.reorderPoints(0, 2, O));

    expect(onOriginPlace).toHaveBeenCalledExactlyOnceWith(A);
    expect(result.current.snapshot.waypoints).toEqual([B, O]);
    expect(result.current.snapshot.destination).toEqual(D);
    expect(result.current.selectedPoint).toEqual({ role: "waypoint", index: 1 });
  });

  it("検索で選んだ地点はその役割で置く（経由地は番号を指せばそれを置き直し、指さなければ足してその経由地を選ぶ）", () => {
    const { result, onOriginPlace } = renderConditions();
    const originShop = candidateAt(A, "出発の店");
    act(() => result.current.placeFound("origin", originShop, null));
    expect(onOriginPlace).toHaveBeenCalledWith(A);
    expect(result.current.foundAt({ ...A })).toEqual(originShop);

    act(() => result.current.selectPoint({ role: "waypoint", index: null }));
    act(() => result.current.placeFound("waypoint", candidateAt(B, "寄る店"), null));
    expect(result.current.waypoints).toEqual([B]);
    expect(result.current.selectedPoint).toEqual({ role: "waypoint", index: 0 });

    act(() => result.current.placeFound("destination", candidateAt(C, "着く店"), null));
    expect(result.current.destination).toEqual(C);

    act(() => result.current.placeFound("waypoint", candidateAt(A, "寄り直す店"), 0));
    expect(result.current.waypoints).toEqual([A]);
  });

  it("地点は保存せず、開き直すと置いていない状態から始まる", () => {
    const first = renderConditions();
    act(() => first.result.current.selectPoint({ role: "waypoint", index: null }));
    act(() => first.result.current.placeAtSelected(A, null));
    act(() => first.result.current.setDestination(B));

    const { result } = reopen(first);

    expect(result.current.waypoints).toEqual([]);
    expect(result.current.destination).toBeNull();
  });
});
