"use client";

import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { Map as MapLibreMap } from "maplibre-gl";
import type { Position } from "geojson";

import { pathInView, revealPath, revealPoint } from "./mapCamera";
import type { RideFollow } from "./useRideFollow";

interface SectionFocus {
  /** 選んでいる区間の形。選んでいなければnull。 */
  sectionPath: readonly Position[] | null;
  /** 地図の小窓を出しているか。 */
  popupOpen: boolean;
  onOutsideChange: (outside: boolean) => void;
  ride: RideFollow | null;
}

/** 地図を形へ寄せる（頼まれたときだけ: 寄せるアイコン・ボタンと、地図で押した区間の小窓の入る所を作るとき。ほかは押す・選ぶだけでは地図は動かさない）と、選んでいる区間が見えている所の外にあるかの知らせ。
 * 返す関数は、渡した形が見えている所に入っていなければ寄せる（点ならその点へ動かし、線ならその線を収める。倍率は今より寄らない。
 * 線の下に空ける高さを渡すと、その分を空けて収める。`evenIfVisible`なら、入っていても見えている所の真ん中へ動かす）。区間の頼みも
 * 同じ関数で寄せる。
 * 走行中は寄せるために追うのを休み（`RideFollow.showing`）、その間に小窓が閉じると追い直す（区間の選びを外すと区間の小窓も閉じる）。 */
export function useSectionFocus(
  mapRef: RefObject<MapLibreMap | null>,
  { sectionPath, popupOpen, onOutsideChange, ride }: SectionFocus,
) {
  const latest = useRef({ onOutsideChange, ride });
  useEffect(() => {
    latest.current = { onOutsideChange, ride };
  });

  const focus = useCallback(
    (shape: readonly Position[], reserveBelowPx = 0, evenIfVisible = false) => {
      const map = mapRef.current;
      if (!map || shape.length === 0) return;
      latest.current.ride?.onShow();
      if (shape.length === 1) revealPoint(map, { longitude: shape[0][0], latitude: shape[0][1] }, evenIfVisible);
      else revealPath(map, shape, reserveBelowPx, evenIfVisible);
    },
    [mapRef],
  );

  // 小窓は区分を選び直す・区間を外す・閉じるのどれでも閉じるので、閉じたことは開いているかの値で受ける。
  const showing = ride?.showing ?? false;
  useEffect(() => {
    if (!popupOpen && showing) latest.current.ride?.onResume();
  }, [popupOpen, showing]);

  // 選び直したときと、地図が動き終えたときに知らせる。
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const shown = map;
    function report() {
      latest.current.onOutsideChange(sectionPath !== null && !pathInView(shown, sectionPath));
    }
    report();
    map.on("moveend", report);
    return () => {
      map.off("moveend", report);
    };
  }, [mapRef, sectionPath]);

  return focus;
}
