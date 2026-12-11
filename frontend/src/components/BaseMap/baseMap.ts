import * as maplibregl from "maplibre-gl";
import type { Map as MapLibreMap } from "maplibre-gl";

import { BASEMAP_STYLE_URL } from "@/components/BaseMap/basemapStyle";
import { configureMaplibreWorker } from "@/components/BaseMap/maplibreWorker";
import { translate } from "@/i18n/config";
import { debugLog } from "@/lib/debugLog";
import { mapDisplay } from "@/types/generated/mapDisplay";

/** 押してから離すまでに指がこれより動いたら、地図をずらす操作。MapLibre の`clickTolerance`へも渡し、MapLibre が地図をずらし始める幅と、
 * 押したかを決める幅を1つにする。 */
export const TAP_TOLERANCE_PX = 3;

const MAP_UI_LOCALE: Record<string, string> = {
  "Map.Title": translate("map.base.title"),
  "AttributionControl.ToggleAttribution": translate("map.base.toggleAttribution"),
  "AttributionControl.MapFeedback": translate("map.base.mapFeedback"),
  "Popup.Close": translate("common.close"),
};

/** 基礎地図のスタイルで地図を作る。載せるもの（ソース・レイヤー）は呼ぶ側が場面（`scene/applyToMap.ts: applyScene`）で当てる。
 * `inset`は本体の地図に添える小さな地図で、操作を受けず、出典は本体の地図が出すので出さない。 */
export function createBaseMap({
  container,
  center,
  zoom,
  inset = false,
}: {
  container: HTMLElement;
  center: [number, number];
  zoom: number;
  inset?: boolean;
}): MapLibreMap {
  // Mapの生成がWorkerを起こすため、作る前に要る。
  configureMaplibreWorker();
  const map = new maplibregl.Map({
    container,
    style: BASEMAP_STYLE_URL,
    center,
    zoom,
    // 地図は傾けない（奥へ倒れると道とルートが読みにくい）。回すのは使うので、回す操作は残す。
    maxPitch: 0,
    touchPitch: false,
    pitchWithRotate: false,
    // 地図をずらし始める幅を、押したかの判断（地図を動かす操作でない押し）と同じにする。
    clickTolerance: TAP_TOLERANCE_PX,
    // 基礎地図の文字は薄れさせずに出し入れする。薄れる間は地図全体を描き直し続け、ずらすたびにその分だけ操作が重くなる。
    fadeDuration: 0,
    // 常に使うデータの出典は、どのレイヤーを出しているかと関係なく出す（宣言はbackend）。
    interactive: !inset,
    attributionControl: inset ? false : { compact: true, customAttribution: [...mapDisplay.alwaysShownAttributions] },
    // デバッグモードの間、MapLibreが出す要求を種別ごとにログする（無効の間debugLogは何もしない）。
    transformRequest: (url, resourceType) => {
      debugLog("map:request", `${resourceType ?? "unknown"} ${url}`);
      return { url };
    },
    locale: MAP_UI_LOCALE,
  });
  // 出典の表示は、データが載った時点でMapLibreが開いた状態（全文）にし、地図を一度ドラッグするまで閉じない。
  // その間地図とほかのUIを覆うため、同じイベントのたびに畳む。
  const attribution = container.querySelector(".maplibregl-ctrl-attrib");
  function collapseAttribution() {
    attribution?.classList.remove("maplibregl-compact-show");
  }
  map.on("styledata", collapseAttribution);
  map.on("sourcedata", collapseAttribution);
  map.once("style.load", () => styledMaps.add(map));
  return map;
}

/** スタイルを一度でも取れた地図。取り直し（`setStyle`）の間も外さない。 */
const styledMaps = new WeakSet<MapLibreMap>();

/** `createBaseMap`で作った地図が、スタイルを一度でも取れたか（`style.load`）。取れる前の`error`はスタイルが取れない失敗で、
 * 取れた後の`error`はタイル1枚等の一過性の失敗（地図は描け、`load`も来る）。 */
export function hasBaseMapStyle(map: MapLibreMap): boolean {
  return styledMaps.has(map);
}

/** 基礎地図が初めて描けたら（`load`）、または描ける前にスタイルが取れずに止まったら、`onSettled`を1度呼ぶ（`failed`は後者か）。
 * 読み込み中の札を外す時。スタイルが取れずに止まると`load`は来ない。 */
export function whenBaseMapSettled(map: MapLibreMap, onSettled: (failed: boolean) => void): void {
  function stop() {
    map.off("load", handleLoad);
    map.off("error", handleError);
  }
  function handleLoad() {
    stop();
    onSettled(false);
  }
  function handleError() {
    if (hasBaseMapStyle(map)) return;
    stop();
    onSettled(true);
  }
  map.on("load", handleLoad);
  map.on("error", handleError);
}
