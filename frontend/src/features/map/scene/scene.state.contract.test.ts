// @vitest-environment node
/** 画面の状態を地図へ伝えたとき、**最後にどうなっているか**。
 *
 * 入口は本番と同じ`sceneInputsFrom`→`buildMapScene`→`applyScene`の1本で、面・道路の線・点・
 * レンズ・気象・ルートのすべてがここを通る。ここでは面・道路の線・ルートを見る。
 *
 * ここで見ないもの:
 * - 点の層と、点の層が隠す基礎地図の店・施設の印 → `scene.points.contract.test.ts`
 * - レンズの線 → `scene.axisLines.contract.test.ts`
 * - 出せるものを全部出した状態で見る、レイヤーを横断する要求 → `scene.allLayers.contract.test.ts`
 */
import { describe, expect, it } from "vitest";

import { evaluateExpression, matchesFilter } from "@/testing/mapExpressions";
import { createRecordingMap } from "@/testing/mapTrace/recordingMap";
import { rebuild, ROAD_LAYERS, roadLayerId, shown } from "@/testing/sceneContract";
import { AREA_SOURCE_ID } from "@/features/map/scene/groups/areaRasters";
import { sceneState } from "@/testing/sceneState";
import { sceneLayerId } from "@/features/map/scene/sceneBuilders";
import { LENS_NEUTRAL_COLOR, UNSELECTED_LENS_ID } from "@/lib/mapDisplay/routeStyleModes";
import { costLensPaint } from "@/lib/mapDisplay/costLensPaint";
import { valueBands } from "@/lib/mapDisplay/valueScale";
import { costRouteStyleModes } from "@/features/map/costLens";
import { costAxisCatalogFromResponse } from "@/hooks/useCostAxisCatalog";
import { costAxisCatalog, costAxisEntry } from "@/testing/costAxes";
import { mapDisplay } from "@/types/generated/mapDisplay";
import { penaltyFields } from "@/testing/routeFixtures";

const areaLayerId = (role: keyof typeof AREA_SOURCE_ID) => sceneLayerId(AREA_SOURCE_ID[role], role);

describe("状態を地図へ伝えた結果", () => {
  describe("面（標高図・土地被覆・起伏）", () => {
    it("表示ONにしたものだけが見えている", () => {
      const { map, handle } = createRecordingMap();

      rebuild(map, shown({ elevation: true, landcover: false }));

      expect(handle.layer(areaLayerId("elevation"))?.visibility).toBe("visible");
      expect(handle.layer(areaLayerId("landcover"))?.visibility).toBe("none");
    });
  });

  describe("道路の線", () => {
    // 同じ道へ複数の線を重ねると後から描いた方が隠す。ON中の本数から対称に割り付ける。
    it("路面と道路種別を同時に出すと、線が左右へ分かれる", () => {
      const { map, handle } = createRecordingMap();

      rebuild(map, shown({ surface: true, highway: true }));

      const offsets = ROAD_LAYERS.map((layer) => handle.layer(roadLayerId(layer.id))?.paint["line-offset"]).filter(
        (value) => value !== undefined,
      );
      expect(offsets).toHaveLength(2);
      expect(offsets[0]).not.toBe(0);
      expect(offsets[0]).toBe(-Number(offsets[1]));
    });
  });

  describe("ルート", () => {
    // 北緯35.6度の上を東へ進む、長さ1kmの区間を2つつないだルート。経度0.01度を1kmの道のりと置く。
    const alongM = (longitude: number) => Math.round((longitude - 139.7) * 100_000);
    const segment = (from: number, to: number) => ({
      distance_km: 1,
      point_distances_m: [alongM(from), alongM(to)],
      ...penaltyFields({}, 1),
      start_longitude: from,
      start_latitude: 35.6,
      end_longitude: to,
      end_latitude: 35.6,
      geometry: {
        type: "LineString",
        coordinates: [
          [from, 35.6],
          [to, 35.6],
        ],
      },
    });
    const route = {
      id: "a",
      geometry: {
        type: "LineString",
        coordinates: [
          [139.7, 35.6],
          [139.72, 35.6],
        ],
      },
      segments: [segment(139.7, 139.71), segment(139.71, 139.72)],
    };

    // ずらさないと、往復で後に描く帰りの濃い線が、走り終えて薄めた行きの線を覆い、地図で走り終えた所が見えない。
    it("走り終えた距離までの区間の線と縁取りを薄め、途中の区間はその地点で分け、線と縁取りは進む向きの左へ縁取りの半分以上ずらす", () => {
      const { map, handle } = createRecordingMap();
      rebuild(
        map,
        sceneState({
          look: {},
          routes: [route] as never,
          selectedRouteId: "a",
          travelledKm: 1.5,
        }),
      );

      const layerOf = (role: string) => handle.layer(handle.layerOrder().find((id) => id.endsWith(`-${role}`))!)!;
      const casingWidth = layerOf("detailCasing").paint["line-width"] as number;
      for (const role of ["detailLine", "detailCasing"]) {
        const layer = layerOf(role);
        // 負は進む向きの左。逆向きの線は道の反対側へ同じだけずれるので、縁取りの半分ずれれば往復の2本の縁取りが接する。
        expect(layer.paint["line-offset"], role).toBeLessThanOrEqual(-casingWidth / 2);
        const { features } = handle.sourceContent(layer.source!)!.data as {
          features: { geometry: { coordinates: number[][] }; properties: Record<string, unknown> }[];
        };
        const drawn = features.map(({ geometry, properties }) => [
          geometry.coordinates.map(([lng]) => Number(lng.toFixed(4))),
          evaluateExpression(layer.paint["line-opacity"] ?? 1, properties),
        ]);
        const travelled = mapDisplay.route.opacities.travelled;
        expect(drawn, role).toEqual([
          [[139.7, 139.71], travelled],
          [[139.71, 139.715], travelled],
          [[139.715, 139.72], 1],
        ]);
      }
    });

    /** 選んだルートの細い線の、区間ごとの色。 */
    const detailColors = (handle: ReturnType<typeof createRecordingMap>["handle"]) => {
      const layer = handle.layer(handle.layerOrder().find((id) => id.endsWith("-detailLine"))!)!;
      const { features } = handle.sourceContent(layer.source!)!.data as {
        features: { properties: Record<string, unknown> }[];
      };
      return features.map((feature) => evaluateExpression(layer.paint["line-color"], feature.properties));
    };

    it.each([
      ["総合のレンズ", "total", [0, 1, 1]],
      ["レンズを選んでいないとき", UNSELECTED_LENS_ID, [0, 1, 1]],
      ["軸のレンズ", "vibration", [0, 1, 0]],
    ] as const)("%s（%s）は、区間の1kmあたりの代償の秒をそのレンズの段で塗る", (_, lens, expected) => {
      // どの段も境目は1kmあたり10秒。区間は2kmずつで、1kmあたり 前: 登坂2・振動2（避ける道300）、中: 振動15、後: 登坂15。
      const bands = { thresholds: [10] };
      const catalog = costAxisCatalogFromResponse(
        costAxisCatalog(
          costAxisEntry("ascent", { lens: bands }),
          costAxisEntry("vibration", { ledger: "burden", lens: bands }),
        ),
      );
      // 2kmの区間の内訳と、backend がそれから導く1kmあたりの値。
      const penalty = (ascent: number, vibration: number, avoided = 0) =>
        penaltyFields({ ascent, vibration }, 2, avoided);
      const { map, handle } = createRecordingMap();
      rebuild(
        map,
        sceneState({
          look: { lens },
          catalog: {
            routeStyleModes: costRouteStyleModes(catalog, "light"),
          },
          routes: [
            {
              ...route,
              segments: [
                { ...segment(139.7, 139.71), distance_km: 2, ...penalty(4, 4, 600) },
                { ...segment(139.71, 139.72), distance_km: 2, ...penalty(0, 30) },
                { ...segment(139.72, 139.73), distance_km: 2, ...penalty(30, 0) },
              ],
            },
          ] as never,
          selectedRouteId: "a",
        }),
      );

      const colors = valueBands(costLensPaint({ lens: bands }, "light")).map((band) => band.color);
      expect(detailColors(handle)).toEqual(expected.map((index) => colors[index]));
    });

    it.each([
      { case: "費用の軸の一覧が届く前（モードが0件）", look: {}, routeStyleModes: [] },
      {
        case: "負荷を数える軸が無い間（何も数えていないのに、評価して1色になったように読ませない）",
        look: { costsCounted: false },
        routeStyleModes: costRouteStyleModes(costAxisCatalogFromResponse(costAxisCatalog()), "light"),
      },
    ])("$case も、ルート線を値に依らず中立色の1色で引く", ({ look, routeStyleModes }) => {
      const { map, handle } = createRecordingMap();
      rebuild(
        map,
        sceneState({
          look,
          catalog: { routeStyleModes },
          routes: [
            {
              ...route,
              segments: [
                { ...segment(139.7, 139.71), distance_km: 2, ...penaltyFields({ ascent: 30 }, 2) },
                { ...segment(139.71, 139.72), distance_km: 2, ...penaltyFields({ ascent: 0 }, 2) },
              ],
            },
          ] as never,
          selectedRouteId: "a",
        }),
      );

      const neutral = evaluateExpression(["to-color", LENS_NEUTRAL_COLOR], {});
      expect(detailColors(handle)).toEqual([neutral, neutral]);
    });

    // 帯がほかの区間の線より後ろにあると、同じ道を折り返す所で隣に並ぶ帰りの線が帯を覆い、どこを選んだか分からない。
    it("選んだ区間の帯は、同じ道を戻るほかの区間の線より手前に敷き、その上に選んだ区間の線だけを描き直す", () => {
      const going = segment(139.7, 139.71);
      const back = { ...segment(139.71, 139.7), point_distances_m: [1000, 2000] };
      const { map, handle } = createRecordingMap();
      rebuild(
        map,
        sceneState({
          look: {},
          routes: [{ ...route, segments: [going, back] }] as never,
          selectedRouteId: "a",
          selectedSection: going as never,
        }),
      );

      const order = handle.layerOrder().filter((id) => handle.layer(id)!.visibility === "visible");
      const at = (role: string) => order.findIndex((id) => id.endsWith(`-${role}`));
      const detail = handle.layer(order[at("detailLine")])!;
      const { features } = handle.sourceContent(detail.source!)!.data as {
        features: { properties: Record<string, unknown> }[];
      };
      // 帯より手前にある、区間の線と同じ塗りの層が描く区間（0: 行き・1: 帰り）。
      const redrawn = order
        .slice(at("selectedSection") + 1)
        .map((id) => handle.layer(id)!)
        .filter((layer) => layer.source === detail.source && layer.paint["line-color"] === detail.paint["line-color"])
        .map((layer) =>
          features.flatMap((feature, index) =>
            matchesFilter(layer.filter ?? true, feature.properties) ? [index] : [],
          ),
        );

      expect(at("selectedSection")).toBeGreaterThan(at("detailLine"));
      expect(redrawn).toEqual([[0]]);
    });
  });
});
