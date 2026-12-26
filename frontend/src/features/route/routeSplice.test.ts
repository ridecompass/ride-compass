// @vitest-environment node
/**
 * `features/route/routeSplice.ts`——候補どうしが別の道を通る区間を対応づけ、選んだ道へ乗り換えた経路を組む。
 * - `pairedStretches`: 2本のEdge id列が別の道を通る区間を、両側で起点に近い順に対応づける。本数が食い違えば対応づけない（null）
 * - `buildSplicedShape`: 選んだ乗り換えを順に当てた経路の形（Edge id・座標・Edgeの境界・Node id）
 * - `splicedSegments`: 乗り換えを当てた経路を、継いだ候補の区間で切り出した並び
 *
 * 経路は`testing/stretchShapes.ts`で地点の並びから組む。当てる乗り換えは
 * `stretchAlternatives.ts: stretchAlternativeGroups`が出したものを使う（乗り換えた後の形から次の乗り換えを求める流れを通す）。
 *
 * ここで見ないもの:
 * - 区間ごとの乗り換え先の集め方（割り方・下限・折り返し・まとめ方） → `stretchAlternatives.test.ts`
 * - 区間を割る下限を画面の設定から引くこと・乗り換え先を地図の帯にすること・選んだ道を積むこと → `useSpliceSession.test.ts`
 * - 編集で作ったルートの元との差 → `routeEditDiff.test.ts`
 */
import { describe, expect, it } from "vitest";

import { makeRouteCandidate, makeRouteSegment } from "@/testing/routeFixtures";
import { candidate, groupsFor, shape, through } from "@/testing/stretchShapes";
import type { RouteCandidate } from "@/types/route";

import { buildSplicedShape, pairedStretches, splicedSegments, type SplicedRouteShape } from "./routeSplice";
import { stretchAlternativeGroups } from "./stretchAlternatives";

describe("pairedStretches", () => {
  it("別の道を通る区間を、両側の範囲（終わりを含まない）で起点に近い順に対応づける", () => {
    expect(pairedStretches(shape("ABCDEF").edgeIds, shape("AUBCDWF").edgeIds)).toEqual([
      { displayed: { start: 0, end: 1 }, target: { start: 0, end: 2 } },
      { displayed: { start: 3, end: 5 }, target: { start: 4, end: 6 } },
    ]);
  });

  it("両側の区間の本数が食い違えば、対応づけずにnull", () => {
    expect(pairedStretches(["a", "b", "c", "d", "e"], ["a", "c", "x", "e"])).toBeNull();
  });
});

/** 同じ形か。道のりは乗り換えの差し引きと、点の道のり（m）からの換算で、浮動小数の最後の桁だけ違いうるので桁を決めて比べる。 */
function expectSameShape(actual: SplicedRouteShape, expected: SplicedRouteShape) {
  const { edgeKms, ...rest } = actual;
  const { edgeKms: expectedKms, ...expectedRest } = expected;
  expect(rest).toEqual(expectedRest);
  expect(edgeKms).toHaveLength(expectedKms.length);
  edgeKms.forEach((km, index) => expect(km).toBeCloseTo(expectedKms[index], 9));
}

describe("buildSplicedShape", () => {
  const byId = (candidates: ReturnType<typeof candidate>[]) => (id: string) =>
    candidates.find((c) => c.id === id)?.shape;

  it("相手の形が引けない乗り換えは当てずに飛ばす", () => {
    const [group] = groupsFor("ABCDE", [candidate("c1", "ABPQDE")]);
    expect(buildSplicedShape(shape("ABCDE"), [group.options[0]], () => undefined)).toEqual(shape("ABCDE"));
  });

  it("乗り換えた後の形から求めた次の乗り換えを順に当てると、両方を通る経路になる", () => {
    const first = candidate("first", "ABPQDEF");
    const second = candidate("second", "ABCDSF");
    const shapeOf = byId([first, second]);
    const afterFirst = buildSplicedShape(shape("ABCDEF"), [groupsFor("ABCDEF", [first])[0].options[0]], shapeOf);
    expectSameShape(afterFirst, shape("ABPQDEF"));

    // 1つ目でEdgeが1本増えたので、2つ目の範囲は乗り換えた後の形に対する位置で求める。
    const next = stretchAlternativeGroups(afterFirst, [second], 0.1);
    const secondOption = next.flatMap((g) => g.options).find((o) => o.edgeIds.includes("D-S"));
    expect(secondOption?.stretch).toEqual({ start: 4, end: 6 });

    const applied = [groupsFor("ABCDEF", [first])[0].options[0], secondOption!];
    expectSameShape(buildSplicedShape(shape("ABCDEF"), applied, shapeOf), shape("ABPQDSF"));
  });
});

describe("splicedSegments", () => {
  /**
   * 地点の並びを通る候補。区間は`edgesPerSegment`本ずつのEdgeにまたがる（本物の区間は道の属性が揃う間で切れ、乗り換えの継ぎ目と揃わない）。
   */
  function route(id: string, names: string, edgesPerSegment: number[]): RouteCandidate {
    const base = through(names);
    let next = 0;
    const segments = edgesPerSegment.map((count) => {
      const parts = base.segments.slice(next, (next += count));
      return makeRouteSegment({
        ...parts[0],
        geometry: {
          type: "LineString",
          coordinates: parts.flatMap((part, i) => part.geometry!.coordinates.slice(i && 1)),
        },
        point_distances_m: parts.flatMap((part, i) => part.point_distances_m!.slice(i && 1)),
        end_latitude: parts[parts.length - 1].end_latitude,
        end_longitude: parts[parts.length - 1].end_longitude,
        distance_km: parts.reduce((km, part) => km + part.distance_km, 0),
      });
    });
    return makeRouteCandidate({ id, ...base, segments });
  }
  /** 地点の並びを通る線（地点の間の中点を含む）。 */
  const path = (names: string) => through(names).geometry.coordinates;

  it("区間の途中の継ぎ目で切り、継いだ後ろの区間は、前の乗り換えで延びた道のりのぶんずらして元の候補から切り出す", () => {
    const routes = [
      route("base", "ABCDEF", [3, 2]),
      route("first", "ABPQDEF", [2, 4]),
      route("second", "ABCDSF", [4, 1]),
    ];
    const routeOf = (id: string) => routes.find((r) => r.id === id);
    const shapeOf = (id: string) => (routeOf(id) ? shape(routeOf(id)!.node_ids.join("")) : undefined);
    const firstOption = groupsFor("ABCDEF", [candidate("first", "ABPQDEF")])[0].options[0];
    const afterFirst = buildSplicedShape(shape("ABCDEF"), [firstOption], shapeOf);
    const secondOption = stretchAlternativeGroups(afterFirst, [candidate("second", "ABCDSF")], 0.1)
      .flatMap((g) => g.options)
      .find((o) => o.edgeIds.includes("D-S"))!;
    const [base, first, second] = routes;

    const pieces = splicedSegments("base", [firstOption, secondOption], shapeOf, routeOf);

    expect(pieces).toEqual([
      { segment: base.segments[0], path: path("AB") },
      { segment: first.segments[0], path: path("BP") },
      { segment: first.segments[1], path: path("PQD") },
      { segment: second.segments[0], path: path("DS") },
      { segment: second.segments[1], path: path("SF") },
    ]);
  });
});
