// @vitest-environment node
/** 動的気象（降水・災害）を地図へ伝えたとき、**最後にどうなっているか**。
 *
 * 1つのチップが複数の名前付きソースを持ち、ソースごとに描き方（ラスタ／マーク／輪郭／
 * ベクタ）が宣言されている。中身は時刻の変化で何度も入れ替わる。
 *
 * どのレイヤーが何を描いているかは、idの綴りではなく、**何も伝えなかったときより増えて見えている
 * レイヤー**と、そのソースへ流し込まれたタイルで見る。
 */
import { describe, expect, it } from "vitest";

import { createRecordingMap, type RecordingMap } from "@/testing/mapTrace/recordingMap";
import { applyScene } from "@/features/map/scene/applyToMap";
import { sceneInputsFrom } from "@/features/map/scene/sceneInputs";
import { sceneState } from "@/testing/sceneState";
import { buildMapScene } from "@/features/map/scene/buildScene";
import type { DynamicWeatherGroupState } from "@/features/map/layers/dynamicWeather";

type Chip = "precipitationNowcast" | "disaster";

function raster(tileUrlTemplate: string) {
  return { visible: true, payload: { kind: "rasterTile" as const, tileUrlTemplate } };
}

function apply(map: unknown, id: Chip, state: DynamicWeatherGroupState) {
  const inputs = sceneInputsFrom(sceneState({ look: { dynamicWeather: { [id]: state } } }));
  applyScene(map as never, buildMapScene(inputs));
}

function visibleLayerIds(handle: RecordingMap): string[] {
  return handle.layerOrder().filter((layerId) => handle.layer(layerId)?.visibility === "visible");
}

/** 動的気象を何も伝えなかったときに見えているレイヤー。 */
const BASELINE = (() => {
  const { map, handle } = createRecordingMap();
  apply(map, "precipitationNowcast", {});
  return new Set(visibleLayerIds(handle));
})();

/** 何も伝えなかったときより増えて見えているレイヤー。 */
function shownByWeather(handle: RecordingMap) {
  return visibleLayerIds(handle)
    .filter((layerId) => !BASELINE.has(layerId))
    .map((layerId) => handle.layer(layerId)!);
}

describe("動的気象を地図へ伝えた結果", () => {
  it("同じチップの中でもソースごとに、中身が来ていて表示ONのものだけが、その中身の描き方のレイヤーで見えている", () => {
    const { map, handle } = createRecordingMap();

    apply(map, "disaster", {
      heavyRain: raster("https://example.test/rain/{z}/{x}/{y}.png"),
      landslide: { visible: false, payload: { kind: "rasterTile", tileUrlTemplate: "https://example.test/ls.png" } },
      inundation: { visible: true, payload: undefined },
    });

    const shown = shownByWeather(handle);
    expect(shown.map((layer) => layer.type)).toEqual(["raster"]);
    expect(handle.sourceContent(shown[0].source!)?.tiles?.[0]).toContain("example.test/rain/{z}/{x}/{y}.png");
  });
});
