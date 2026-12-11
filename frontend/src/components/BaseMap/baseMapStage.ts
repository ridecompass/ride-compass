import type { Map as MapLibreMap } from "maplibre-gl";

/** 地図の読み込みの段。`styled`はスタイルを一度でも取れた（`style.load`）、`loaded`は一度でも描けた（`load`。タイルが描ける前に
 * `style.load`が来るので、`styled`の後）。取り直し（`setStyle`）の間も戻さない。 */
interface BaseMapTag {
  __rcBaseMapStage?: "styled" | "loaded";
}

function tagOf(map: MapLibreMap): BaseMapTag {
  return map as unknown as BaseMapTag;
}

/** スタイルを一度でも取れた印を付ける（描けた後は戻さない）。 */
export function markBaseMapStyled(map: MapLibreMap): void {
  tagOf(map).__rcBaseMapStage ??= "styled";
}

/** 一度でも描けた印を付ける。 */
export function markBaseMapLoaded(map: MapLibreMap): void {
  tagOf(map).__rcBaseMapStage = "loaded";
}

/** `createBaseMap`で作った地図が、スタイルを一度でも取れたか（`style.load`）。取れる前の`error`はスタイルが取れない失敗で、
 * 取れた後の`error`はタイル1枚等の一過性の失敗（地図は描け、`load`も来る）。 */
export function hasBaseMapStyle(map: MapLibreMap): boolean {
  return tagOf(map).__rcBaseMapStage !== undefined;
}

/** `createBaseMap`で作った地図が、一度でも描けたか（`load`）。一度しか来ない`load`を待つ判断に`map.isStyleLoaded()`を使うと、
 * 描けた後に頼まれた分がいつまでも走らない。 */
export function hasBaseMapLoaded(map: MapLibreMap): boolean {
  return tagOf(map).__rcBaseMapStage === "loaded";
}
