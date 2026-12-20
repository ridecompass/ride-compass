"use client";

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import * as maplibregl from "maplibre-gl";
import type { Map as MapLibreMap, Marker } from "maplibre-gl";

import type { Coordinates, LocationSource, PinRole } from "@/types/route";
import { originMarkColor, PIN_MARK_BACKGROUND, PinMark, pinMarkName } from "@/components/PinMark/PinMark";
import { runWhenStyleReady } from "@/features/map/layers/mapStyleOps";

import { revealPoint } from "./mapCamera";

// 地点のピンの器: 白い丸（`PIN_MARK_BACKGROUND`）。出発地・経由地・目的地で同じ形にし、中の記号（PinMark）をReactでportalして
// 描く。左右対称なので、アンカーは地点＝中心（"center"）。影はどの配色の上でも輪郭が消えないため、touch-action:noneは指の起点が
// ピンに乗ってもパンとして確定させるため。
function createPinElement(role: PinRole, label?: string): HTMLDivElement {
  const el = document.createElement("div");
  el.setAttribute("role", "img");
  el.setAttribute("aria-label", pinMarkName(role, label));
  el.style.cssText =
    `width:32px; height:32px; border-radius:50%; background:${PIN_MARK_BACKGROUND}; display:flex; ` +
    "align-items:center; justify-content:center; box-shadow:0 1px 4px rgba(0,0,0,0.4); " +
    "touch-action:none;";
  return el;
}

/** 印を出すか・つかめるかを、印を作り直さずに当てる（出さない印は押しも受けない）。 */
function applyPinState(marker: Marker, { shown, editable }: PinState) {
  marker.setDraggable(editable);
  const element = marker.getElement();
  element.style.cursor = pinCursor(editable);
  element.style.visibility = shown ? "visible" : "hidden";
}

interface PinState {
  shown: boolean;
  editable: boolean;
}

/** 地点の印を地図へ置き、つかんで動かす・押す操作を結ぶ。出すか・つかめるかは、あとから切り替える。 */
function addPointMarker(
  map: MapLibreMap,
  point: Coordinates,
  element: HTMLDivElement,
  state: PinState,
  handlers: { onMove: (coordinates: Coordinates) => void; onPress: (at: Coordinates) => boolean },
): Marker {
  const marker = new maplibregl.Marker({ element, anchor: "center" })
    .setLngLat([point.longitude, point.latitude])
    .addTo(map);
  applyPinState(marker, state);
  marker.on("dragend", () => {
    const lngLat = marker.getLngLat();
    handlers.onMove({ latitude: lngLat.lat, longitude: lngLat.lng });
  });
  // 押しを受けた（true）ときは地図へ通さない。受けなければ地図へ通し、印の下の物を地図の押しとして開かせる（印は地図の器の中に
  // あり、止めなければ地図の押しになる）。つかんで動かした終わりの押しは、MapLibre の`Marker`が動かす間印に押しを当てないので来ない。
  element.addEventListener("click", (event) => {
    const { lat, lng } = marker.getLngLat();
    if (handlers.onPress({ latitude: lat, longitude: lng })) event.stopPropagation();
  });
  return marker;
}

/** 動かせる間はつかめる形。動かせない間（区間の入れ替え・走行中のロック）は、押しを地図へ通すので押せる形にしない。 */
function pinCursor(editable: boolean): string {
  return editable ? "grab" : "default";
}

interface MapMarkersInputs {
  location: Coordinates;
  /** 出発地点の色。位置が取れず既定の地点（"default"）のときだけ灰色にする。 */
  locationSource: LocationSource;
  waypoints: Coordinates[];
  destination: Coordinates | null;
  /** 地点の印を出すか。 */
  pointsShown: boolean;
  /** 地点をつかんで動かせ、押すとその地点の小窓を開くか。falseの間、印の押しは地図へ通す。 */
  pointsEditable: boolean;
  onOriginMove: (coordinates: Coordinates) => void;
  onWaypointMove: (index: number, coordinates: Coordinates) => void;
  onDestinationMove: (coordinates: Coordinates) => void;
  /** 動かせる間に地点の印を押したとき（印の位置）。 */
  onPinPress: (at: Coordinates) => void;
}

/**
 * 地図の地点の印（出発地・経由地・目的地）の作成・位置の更新・ドラッグ・後始末。
 * 印の中身（PinMark）は、返すportalを地図の部品が描く。
 */
export function useMapMarkers(
  mapRef: RefObject<MapLibreMap | null>,
  { location, locationSource, waypoints, destination, pointsShown, pointsEditable, ...handlers }: MapMarkersInputs,
): ReactNode {
  const markerRef = useRef<Marker | null>(null);
  // 出発地点の印に当てた色の元。Markerは位置の更新で色を変えられないため、色が変わるときだけ作り直す。
  const appliedMarkerSourceRef = useRef<LocationSource | null>(null);
  const waypointMarkersRef = useRef<Marker[]>([]);
  const destinationMarkerRef = useRef<Marker | null>(null);
  // 出発地点の印の器（Markerの要素）と、中身の印の色。
  const [originMark, setOriginMark] = useState<{ element: HTMLDivElement; color: string } | null>(null);
  // 経由地・目的地の印の器（Markerの要素）。中身の印はportalで描く。
  const [waypointMarks, setWaypointMarks] = useState<HTMLDivElement[]>([]);
  const [destinationMark, setDestinationMark] = useState<HTMLDivElement | null>(null);
  // 印の操作（作ったときに一度だけ結ぶ）が、いまのpropsを読むための参照。
  const latestProps = { pinState: { shown: pointsShown, editable: pointsEditable }, ...handlers };
  const latest = useRef(latestProps);
  useEffect(() => {
    latest.current = latestProps;
  });
  // 印を押したとき。動かせる間だけ受けてその地点の小窓を開き、受けなければ地図へ通す。
  const pressPoint = (at: Coordinates) => {
    if (!latest.current.pinState.editable) return false;
    latest.current.onPinPress(at);
    return true;
  };
  // 出発地点をドラッグで動かした直後の1回だけ、位置の更新でカメラを動かさない（重ねた部品の下へ置いても、指で置いた所から動かさない）。
  const skipNextRevealRef = useRef(false);

  // 地図を片付けたら、印は破棄した地図に付いたままなので捨てる（Strict Modeの二重マウントで、残った印が新しい地図に付かない）。
  useEffect(
    () => () => {
      markerRef.current = null;
      appliedMarkerSourceRef.current = null;
      waypointMarkersRef.current = [];
      destinationMarkerRef.current = null;
    },
    [],
  );

  // 位置が変わったら地図と出発地点の印を更新する。印をドラッグで動かした先は「地点を置く」へ渡す。
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const applyLocation = () => {
      if (skipNextRevealRef.current) {
        skipNextRevealRef.current = false;
      } else {
        revealPoint(map, location);
      }

      if (markerRef.current && appliedMarkerSourceRef.current === locationSource) {
        markerRef.current.setLngLat([location.longitude, location.latitude]);
      } else {
        markerRef.current?.remove();
        const color = originMarkColor(locationSource !== "default");
        const element = createPinElement("origin");
        setOriginMark({ element, color });
        markerRef.current = addPointMarker(map, location, element, latest.current.pinState, {
          onMove: (coordinates) => {
            skipNextRevealRef.current = true;
            latest.current.onOriginMove(coordinates);
          },
          onPress: pressPoint,
        });
        appliedMarkerSourceRef.current = locationSource;
      }
    };

    runWhenStyleReady(map, applyLocation);
  }, [mapRef, location, locationSource]);

  // 経由地の印（数件なので作り直す）。番号で通る順を示す。
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const applyWaypointMarkers = () => {
      waypointMarkersRef.current.forEach((marker) => marker.remove());
      const elements = waypoints.map((_, index) => createPinElement("waypoint", String(index + 1)));
      waypointMarkersRef.current = waypoints.map((point, index) =>
        addPointMarker(map, point, elements[index], latest.current.pinState, {
          onMove: (coordinates) => latest.current.onWaypointMove(index, coordinates),
          onPress: pressPoint,
        }),
      );
      setWaypointMarks(elements);
    };

    runWhenStyleReady(map, applyWaypointMarkers);
  }, [mapRef, waypoints]);

  // 印を出すか・つかめるかは、印を作り直さずに切り替える——出発地の印を作り直すeffect（上）はカメラ移動を伴うため、
  // パネルを切り替えるたびに地図が飛んでしまう。
  useEffect(() => {
    for (const marker of [markerRef.current, ...waypointMarkersRef.current, destinationMarkerRef.current]) {
      if (marker) applyPinState(marker, { shown: pointsShown, editable: pointsEditable });
    }
  }, [pointsShown, pointsEditable]);

  // 目的地の印。
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const applyDestinationMarker = () => {
      destinationMarkerRef.current?.remove();
      destinationMarkerRef.current = null;
      setDestinationMark(null);
      if (!destination) return;
      const element = createPinElement("destination");
      setDestinationMark(element);

      destinationMarkerRef.current = addPointMarker(map, destination, element, latest.current.pinState, {
        onMove: (coordinates) => latest.current.onDestinationMove(coordinates),
        onPress: pressPoint,
      });
    };

    runWhenStyleReady(map, applyDestinationMarker);
  }, [mapRef, destination]);

  return (
    <>
      {originMark !== null &&
        createPortal(<PinMark role="origin" size={20} originColor={originMark.color} />, originMark.element)}
      {waypointMarks.map((element, index) =>
        createPortal(<PinMark role="waypoint" label={String(index + 1)} size={20} />, element, `waypoint-${index}`),
      )}
      {destinationMark !== null && createPortal(<PinMark role="destination" size={20} />, destinationMark)}
    </>
  );
}
