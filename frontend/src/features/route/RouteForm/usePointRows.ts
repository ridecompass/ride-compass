import { pointNames } from "@/features/route/pointNames";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import { usePlaceAreas } from "@/features/route/usePlaceAreas";
import { pointSequence, samePointTarget } from "@/features/route/usePointPlacement";
import { pointCandidate } from "@/lib/placeCandidate";
import type { Coordinates, PlaceCandidate, PointTarget } from "@/types/route";

interface PointRowsSource {
  conditions: Pick<GenerationConditionsState, "loop" | "waypoints" | "destination" | "foundAt" | "selectedPoint">;
  origin: Coordinates;
  originManual: boolean;
  originLocated: boolean;
  originFound: PlaceCandidate | null;
}

/**
 * 地点の一覧の行（出発地・経由地・目的地を通る順に）と、行ごとの名前、選んでいる行。名前を持たない地点は、位置から引いた辺りで呼ぶ。
 * 置いていない目的地は空の行（名前が null）で、周回の間は目的地の行を持たない。
 */
export function usePointRows({ conditions, origin, originManual, originLocated, originFound }: PointRowsSource) {
  const { loop, waypoints, destination, foundAt, selectedPoint: selected } = conditions;
  const originPlaced = originLocated ? origin : null;
  const areaOf = usePlaceAreas([originPlaced, ...waypoints, destination].filter((point) => point !== null));
  const names = pointNames({
    waypoints,
    destination,
    foundAt,
    originFound,
    originManual,
    originLocated,
    areas: { origin, areaOf },
  });

  const sequence = pointSequence(loop, { origin: originPlaced, waypoints, destination });
  const targets = sequence.map((slot) => slot.target);
  const rowPoints = sequence.map((slot) => slot.at);
  const rowNames = pointSequence<string | null>(loop, {
    origin: originLocated ? names.origin : null,
    waypoints: names.waypoints,
    destination: destination === null ? null : names.destination,
  }).map((slot) => slot.at);
  const isSelected = (target: PointTarget) => samePointTarget(target, selected);

  const selectedIndex = targets.findIndex(isSelected);
  // 選んでいる行に置いている地点を、保存する形で（探して置いた地点はその候補のまま、地図で置いた地点は辺りを名前と辺りにする）。
  const selectedPlaced = ((): PlaceCandidate | null => {
    const at = selectedIndex < 0 ? null : rowPoints[selectedIndex];
    const name = selectedIndex < 0 ? null : rowNames[selectedIndex];
    if (at === null || name === null) return null;
    const found = selected.role === "origin" ? originFound : foundAt(at);
    if (found !== null) return found;
    const area = areaOf(at);
    return pointCandidate(at, area ?? name, area);
  })();

  return { targets, rowNames, isSelected, selectedPlaced };
}
