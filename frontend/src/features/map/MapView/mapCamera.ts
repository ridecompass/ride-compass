import type { Map as MapLibreMap } from "maplibre-gl";

import type { Position } from "geojson";

import type { Coordinates } from "@/types/route";
import { runWhenStyleReady } from "@/features/map/layers/mapStyleOps";
import { debugLog } from "@/lib/debugLog";
import type { RouteFitObscuredPx } from "@/lib/mapOverlayEdges";
import { cameraPadding, computePathBounds, visibleCenterOffset } from "@/lib/routeFit";

import type { ScreenBox } from "./popupPlacement";

/**
 * 線（ルート・選んだ区間・押した道）が見えている所に全部は入っていなければ、全部入るように動かす（`evenIfVisible`なら、入っていても
 * 見えている所の真ん中へ動かす）。今より寄らない——倍率は利用者の
 * もので、入らないときに引くだけにする。`reserveBelowPx`を渡すと、線の下にその高さ（線の下へ出す小窓の分）を空けて収め、地図の向きも
 * 変えない——小窓を出す所を作るだけで、向き（走行中の進む向きを上にした地図）は利用者のもの。渡さなければ北を上にして収める。
 */
export function revealPath(map: MapLibreMap, path: readonly Position[], reserveBelowPx = 0, evenIfVisible = false) {
  const bounds = computePathBounds([path]);
  if (bounds === null) return;

  runWhenStyleReady(map, () => {
    const visible = cameraPadding(map.getCanvas());
    const padding = { ...visible, bottom: visible.bottom + reserveBelowPx };
    debugLog("map:viewport", "線を見せる余白", { padding });
    const box = visibleScreenBox(map, padding);
    if (!evenIfVisible && path.every((point) => onScreen(map, point, box))) return;
    map.fitBounds(bounds, {
      padding,
      maxZoom: map.getZoom(),
      ...(reserveBelowPx === 0 ? {} : { bearing: map.getBearing() }),
    });
  });
}

/** 線を全部、見えている所に収める。`revealPath`と違い、今より寄ることもある（寄る上限は`maxZoom`。渡さなければ地図の上限）。 */
export function fitPaths(map: MapLibreMap, paths: readonly (readonly Position[])[], maxZoom?: number) {
  const bounds = computePathBounds(paths);
  if (bounds === null) return;
  runWhenStyleReady(map, () => {
    const padding = cameraPadding(map.getCanvas());
    debugLog("map:viewport", "線を見せる余白", { padding });
    map.fitBounds(bounds, { padding, ...(maxZoom === undefined ? {} : { maxZoom }) });
  });
}

/** 地図の上に重ねた部品を避けた、見えている所（画面のpx）。余白を渡さなければ、寄せる・収めるときの余白（`cameraPadding`）で決める。 */
export function visibleScreenBox(
  map: MapLibreMap,
  padding: Required<RouteFitObscuredPx> = cameraPadding(map.getCanvas()),
): ScreenBox {
  const canvas = map.getCanvas();
  return {
    left: padding.left,
    top: padding.top,
    right: canvas.clientWidth - padding.right,
    bottom: canvas.clientHeight - padding.bottom,
  };
}

function onScreen(map: MapLibreMap, [lng, lat]: Position, box: ScreenBox): boolean {
  const { x, y } = map.project([lng, lat]);
  return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
}

/** 線の点の1つでも、地図の上に重ねた部品を避けた見えている所にあるか。 */
export function pathInView(map: MapLibreMap, path: readonly Position[]): boolean {
  const visible = visibleScreenBox(map);
  return path.some((point) => onScreen(map, point, visible));
}

/**
 * 地図を寄せる頼み。寄せるのは利用者の操作が原因のときだけで、その操作の手続きが新しい頼みを置く（値の移り変わりから寄せない）。
 * 地図は頼みが替わるたびに、その操作の更新を描いたあとで1回寄せる。地図をまだ作っていなければ何もしない。
 * - `point`: 点を見せる。`evenIfVisible`なら、見えている所の中にあっても真ん中へ動かす。
 * - `route`: ルートの線を収める。`fill`なら今より寄る場合も含めて見えている所いっぱいに、でなければ全部は入っていないときだけ今より
 *   寄らずに収める。走行中に追っている間は収めない（追う側が地図を動かす）。
 * - `section`: 選んでいる区間を見せる（走行中は追うのを休み、小窓を閉じると追い直す）。
 * - `splice`: 入れ替え先の帯（選んでいる組があればその組）と、入れ替えると外れる区間が全部入る所へ寄せる。
 * - `zoom`: 中心を動かさずにその拡大率へ寄せる。
 */
export type CameraRequest =
  | { kind: "point"; point: Coordinates; evenIfVisible?: boolean }
  | { kind: "route"; path: readonly Position[]; fill: boolean }
  | { kind: "section" }
  | { kind: "splice" }
  | { kind: "zoom"; zoom: number };

/**
 * 地点を倍率を変えずに見えている所の真ん中へ動かす。`evenIfVisible`でなければ、見えている所の中にあるときは動かさない。
 * `easeTo`の`padding`は動かしたあとも地図に残るので、残らない`offset`でずらす。
 */
export function revealPoint(map: MapLibreMap, point: Coordinates, evenIfVisible = false) {
  runWhenStyleReady(map, () => {
    if (!evenIfVisible && pathInView(map, [[point.longitude, point.latitude]])) return;
    map.easeTo({ center: [point.longitude, point.latitude], offset: visibleCenterOffset(map.getCanvas()) });
  });
}
