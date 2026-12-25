"use client";

import { useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import { placeAreaQuery } from "@/features/route/usePlaceAreas";
import { savedPlaceAt } from "@/features/route/savedPlaces";
import { toggleSaved, type SavedPlacesState } from "@/features/route/useSavedPlaces";
import type { CameraRequest } from "@/features/map/MapView/mapCamera";
import { translate } from "@/i18n/config";
import { pointCandidate } from "@/lib/placeCandidate";
import { getQueryClient } from "@/lib/queryClient";
import type { Coordinates, PinRole, PlaceCandidate, PointTarget, SpotPlacement } from "@/types/route";

/**
 * 地点を置く手続き（地点の一覧の行・地図の小窓のボタン）と、出発地を聞く手続き。
 * `showConditions`は「ルート設定」の条件を見せ（隠している板は出さない）、`openConditions`は必ず開く。
 */
export function usePointPlacing({
  conditions,
  savedPlaces,
  showOnMap,
  showConditions,
  openConditions,
}: {
  conditions: GenerationConditionsState;
  savedPlaces: SavedPlacesState;
  showOnMap: (request: CameraRequest) => void;
  showConditions: () => void;
  openConditions: () => void;
}) {
  // 地点を置いたら、どの画面からでも「ルート設定」の条件へ移り、置いた地点を選んでその行を見せ、地図をそこへ寄せる（ピンを地図で
  // つかんで直すため。足した経由地は`conditions.placePoint`が選ぶ）。目的地は、周回なら目的地へ向かう形に替えてから置く。
  function placePoint(role: PinRole, at: Coordinates, spot: PlaceCandidate | null, waypointIndex: number | null) {
    if (role === "destination" && conditions.loop) conditions.switchShape(false);
    conditions.placePoint(role, at, spot, waypointIndex);
    // 出発地は、置いた知らせ（`onOriginPlace`）が見せる。
    if (role !== "origin") showOnMap({ kind: "point", point: at });
    showConditions();
  }
  // 探した・保存した地点を、地点の一覧の行`target`に置く。
  function placeAt(target: PointTarget, candidate: PlaceCandidate) {
    const at = { latitude: candidate.latitude, longitude: candidate.longitude };
    placePoint(target.role, at, candidate, target.role === "waypoint" ? target.index : null);
  }
  // 地図の小窓のボタンで置く。保存は、地点を変えずにこの端末に保存する（保存済みなら保存をやめる）。
  async function placeSpot(at: Coordinates, name: string | null, as: SpotPlacement) {
    if (as !== "save") return placePoint(as, at, name === null ? null : pointCandidate(at, name), null);
    // 辺りを添え、名前の無い所は辺りを名前にする（同じ名前の保存は置き換わるので、決まった名前で保存すると前の保存が消える）。
    await toggleSaved(
      savedPlaces,
      async () => {
        const area = await getQueryClient()
          .fetchQuery(placeAreaQuery(at))
          .catch(() => null);
        return pointCandidate(at, name ?? area ?? translate("route.points.mapPlaced"), area);
      },
      savedPlaceAt(savedPlaces.places, at),
    );
  }

  // 出発地が仮の地点のまま「生成」を押したか。出発地が実際の位置になるまで、出発地の行を強調する。
  const [originAsked, setOriginAsked] = useState(false);
  // 出発地の行を「ルート設定」の条件に出して描き切り、その行へフォーカスを移す（直す所へ目と読み上げを移す。押すたびに移す）。
  const originRowRef = useRef<HTMLLIElement>(null);
  function askOrigin() {
    flushSync(() => {
      conditions.selectPoint({ role: "origin" });
      openConditions();
      setOriginAsked(true);
    });
    originRowRef.current?.focus();
  }

  return { placeAt, placeSpot, askOrigin, originAsked, originRowRef };
}
