import * as maplibregl from "maplibre-gl";
import type { Map as MapLibreMap } from "maplibre-gl";

import { BASEMAP_STYLE_URL } from "@/features/map/basemapStyle";
import { TAP_TOLERANCE_PX } from "@/features/map/MapView/mapGestures";
import { configureMaplibreWorker } from "@/features/map/maplibreWorker";
import type { MapViewport } from "@/features/map/view/mapLook";
import { translate } from "@/i18n/config";
import { debugLog } from "@/lib/debugLog";
import { mapDisplay } from "@/types/generated/mapDisplay";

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
  return map;
}

/** 地図が今見ている範囲。 */
export function viewportOf(map: MapLibreMap): MapViewport {
  const bounds = map.getBounds();
  return {
    west: bounds.getWest(),
    south: bounds.getSouth(),
    east: bounds.getEast(),
    north: bounds.getNorth(),
    zoom: map.getZoom(),
    bearing: map.getBearing(),
  };
}
