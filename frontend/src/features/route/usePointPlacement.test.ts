/**
 * 地点（`usePointPlacement.ts`。出発地以外）——役を指して置くこと（経由地は足すか、何番目を置き直すか）と、経由地・目的地を
 * 動かす・消すこと、出発地・経由地・目的地の通る順の入れ替えと選んでいる行、検索・名前のある点で置いた地点の候補（その位置のままの
 * 間だけ）と、周回の間に覚えておく目的地。
 *
 * ここで見ないもの:
 * - 置いた出発地を位置の持ち主が受け取ったあと → `hooks/useLocation.test.ts`
 * - 地図の小窓から置く場面 → `app/page.map.test.tsx`
 * - 条件を生成へ送る形 → `useRouteGeneration.test.ts`
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import type { Coordinates, PlaceCandidate, PointTarget } from "@/types/route";

import { usePointPlacement } from "./usePointPlacement";

const A: Coordinates = { latitude: 35.1, longitude: 139.1 };
const B: Coordinates = { latitude: 35.2, longitude: 139.2 };
const C: Coordinates = { latitude: 35.3, longitude: 139.3 };
const D: Coordinates = { latitude: 35.4, longitude: 139.4 };
/** 出発地の位置（位置の持ち主が持ち、入れ替えのときに渡す）。 */
const O: Coordinates = { latitude: 35.5, longitude: 139.5 };

/** 目的地を置くのは周回を外した間なので、既定は周回を外しておく。 */
function renderPoints() {
  const onOriginPlace = vi.fn();
  const rendered = renderHook(({ loop }) => usePointPlacement({ loop, onOriginPlace }), {
    initialProps: { loop: false },
  });
  return { ...rendered, onOriginPlace };
}

/** 地点`at`で当たった施設の候補。 */
function candidateAt(at: Coordinates, name: string): PlaceCandidate {
  return { kind: "facility", level: "point", name, area: null, ...at };
}

function point(index: number): Coordinates {
  return { latitude: 35 + index / 100, longitude: 139 };
}

/** 経由地を、地点ごとに足す。 */
function addWaypoints(result: ReturnType<typeof renderPoints>["result"], points: Coordinates[]) {
  for (const at of points) act(() => result.current.placePoint("waypoint", at, null, null));
}

describe("地点", () => {
  it("生成が受け付ける数に達したら、それ以上は経由地を足さない（開いた候補の一覧から、達した後にも選べる）", () => {
    const max = routeGenerateConfig.max_waypoints;
    const { result } = renderPoints();
    addWaypoints(result, [...Array(max + 1).keys()].map(point));
    act(() => result.current.placePoint("waypoint", A, candidateAt(A, "寄る店"), null));

    expect(result.current.waypoints).toEqual([...Array(max).keys()].map(point));
    expect(result.current.foundAt(A)).toBeNull();
  });

  it("店など名前のある点に置くと、置いた地点を選び、その点の候補として置く（名前はその位置のままの間だけ返す）", () => {
    const { result } = renderPoints();
    const shop = candidateAt(C, "着く店");

    act(() => result.current.placePoint("destination", C, shop, null));
    expect(result.current.destination).toEqual(C);
    expect(result.current.selectedPoint).toEqual({ role: "destination" });
    expect(result.current.foundAt(result.current.destination)).toEqual(shop);

    act(() => result.current.setDestination(point(0)));
    expect(result.current.foundAt(result.current.destination)).toBeNull();
  });

  it.each([
    // 番号を詰めた後ろの経由地を選んだままにすると、選んでいない経由地の行を選んだことになる。
    {
      label: "選んだ経由地が消えたら、出発地の行に戻る",
      selected: 1,
      removed: 1,
      after: { role: "origin" },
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
    const { result } = renderPoints();
    addWaypoints(result, [A, B, C]);
    act(() => result.current.selectPoint({ role: "waypoint", index: selected }));

    act(() => result.current.removeWaypoint(removed));

    expect(result.current.waypoints).toEqual([A, B, C].toSpliced(removed, 1));
    expect(result.current.selectedPoint).toEqual(after);
  });

  // 置いた地点が置いた位置の役割になり（先頭は位置の持ち主へ出発地として渡す）、選んでいた地点は番号・役割が
  // 変わっても同じ地点を選んだままにする（番号のままだと、選んだ行が入れ替わった別の地点を指す）。並びは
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
      destinationAfter: C,
      after: { role: "waypoint", index: 0 },
    },
    {
      label: "置いていない目的地の席へ経由地を動かすと、目的地になる",
      destination: null,
      from: 1,
      to: 4,
      selected: { role: "waypoint", index: 0 },
      waypoints: [B, C],
      destinationAfter: A,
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
    destinationAfter?: Coordinates;
    after: PointTarget;
  }[])(
    "通る順を入れ替える: $label",
    ({ destination, from, to, selected, origin, waypoints, destinationAfter, after }) => {
      const { result, onOriginPlace } = renderPoints();
      addWaypoints(result, [A, B, C]);
      if (destination !== null) act(() => result.current.setDestination(destination));
      act(() => result.current.selectPoint(selected));

      act(() => result.current.reorderPoints(from, to, O));

      expect(result.current.waypoints).toEqual(waypoints);
      expect(result.current.destination).toEqual(destinationAfter ?? destination);
      if (origin === undefined) expect(onOriginPlace).not.toHaveBeenCalled();
      else expect(onOriginPlace).toHaveBeenCalledExactlyOnceWith(origin);
      expect(result.current.selectedPoint).toEqual(after);
    },
  );

  it("周回の間は目的地を並びに入れず、出発地を動かすと、次の地点が出発地になり、覚えている目的地はそのまま残す", () => {
    const { result, rerender, onOriginPlace } = renderPoints();
    act(() => result.current.setDestination(D));
    rerender({ loop: true });
    addWaypoints(result, [A, B]);
    act(() => result.current.selectPoint({ role: "origin" }));

    act(() => result.current.reorderPoints(0, 2, O));

    expect(onOriginPlace).toHaveBeenCalledExactlyOnceWith(A);
    expect(result.current.waypoints).toEqual([B, O]);
    expect(result.current.selectedPoint).toEqual({ role: "waypoint", index: 1 });
    rerender({ loop: false });
    expect(result.current.destination).toEqual(D);
  });

  it("地点はその役割で置く（経由地は番号を指せばそれを置き直し、指さなければ足してその経由地を選ぶ）", () => {
    const { result, onOriginPlace } = renderPoints();
    const originShop = candidateAt(A, "出発の店");
    act(() => result.current.placePoint("origin", A, originShop, null));
    expect(onOriginPlace).toHaveBeenCalledWith(A);
    expect(result.current.foundAt({ ...A })).toEqual(originShop);

    act(() => result.current.placePoint("waypoint", B, candidateAt(B, "寄る店"), null));
    expect(result.current.waypoints).toEqual([B]);
    expect(result.current.selectedPoint).toEqual({ role: "waypoint", index: 0 });

    act(() => result.current.placePoint("destination", C, candidateAt(C, "着く店"), null));
    expect(result.current.destination).toEqual(C);

    act(() => result.current.placePoint("waypoint", A, candidateAt(A, "寄り直す店"), 0));
    expect(result.current.waypoints).toEqual([A]);
  });
});
