"use client";

/** 道路の色を避け方ごとにするか（一覧の切り替えと、避け方を選ぶ所の「避け方の色で表示」）と、している間に地図の道へ塗る避け方・層の表示・
 * 段ごとのチェック。 */
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";

import type { MapLayerVisibility } from "@/features/map/layers/mapLayers";
import type { RoadColoring } from "@/features/map/MapOverlayControls/MapOverlayControls";
import { FOOTPATH } from "@/features/map/scene/groups/footpaths";
import { useClientConfig } from "@/hooks/useClientConfig";
import { useStoredState } from "@/hooks/useStoredState";
import type { MapTheme } from "@/lib/mapTheme";
import {
  avoidanceChoiceOf,
  avoidanceLevelOf,
  classAvoidanceOf,
  levelPaintOf,
  type AvoidanceLevel,
  type AvoidanceRow,
} from "@/lib/roadAvoidance";
import type { RoadAvoidanceOverride, RoadMapLayerView } from "@/types/route";

import { hiddenAfterLevelCheck, hiddenLevelsOf, levelChecksOf } from "./avoidanceLevelChecks";
import { hiddenKeysOf } from "./legendFilters";
import type { HiddenLegendKeys } from "./mapLook";

interface RoadAvoidanceColoringInputs {
  roadLayers: readonly RoadMapLayerView[];
  /** 一覧で出している層（端末に覚えた表示）。 */
  shownLayers: MapLayerVisibility;
  /** 道の区分ごとの今の避け方（選んだ避け方だけ。選んでいない行は既定の避け方）。 */
  roadAvoidance: RoadAvoidanceOverride;
  mapTheme: MapTheme;
  /** 避け方を選ぶ所を出しているか。「避け方の色で表示」は、出している間だけ効く。 */
  detailsShown: boolean;
  /** 凡例で隠した鍵。段のチェックはこれを読み書きし、地図へは遅らせた`debouncedHidden`で塗る道を絞る。 */
  hidden: HiddenLegendKeys;
  debouncedHidden: HiddenLegendKeys;
  setHidden: (update: (current: HiddenLegendKeys) => HiddenLegendKeys) => void;
}

export function useRoadAvoidanceColoring({
  roadLayers,
  shownLayers,
  roadAvoidance,
  mapTheme,
  detailsShown,
  hidden,
  debouncedHidden,
  setHidden,
}: RoadAvoidanceColoringInputs) {
  const t = useTranslations("map");
  const avoidance = useClientConfig().roadClasses.avoidance;
  // 「避け方の色で表示」を押しているか。端末に覚えず、避け方を選ぶ所を閉じたら外す。
  const [roadsOnMap, setRoadsOnMap] = useState(false);
  if (roadsOnMap && !detailsShown) setRoadsOnMap(false);
  // 避け方の行を持つ道の層（道路の色の切り替えが効く層）。
  const layerIds = useMemo(
    () => roadLayers.map((layer) => layer.id).filter((id) => avoidance.rows.some((row) => row.section === id)),
    [roadLayers, avoidance.rows],
  );
  // 「避け方の色で表示」を押している間、避け方の層を1つも出していなければ、指定のある段（色を持つ段）の行のある層を出す（出さないと何も
  // 塗られない）。出すのは地図だけで、保存した層の表示は変えない。
  const layerVisibility = useMemo(() => {
    if (!roadsOnMap || layerIds.some((id) => shownLayers[id] === true)) return shownLayers;
    const designated = new Set(avoidance.levels.filter(({ color }) => color !== null).map(({ key }) => key));
    const painted = layerIds.filter((id) =>
      avoidance.rows.some((row) => row.section === id && designated.has(avoidanceLevelOf(row, roadAvoidance))),
    );
    return { ...shownLayers, ...Object.fromEntries(painted.map((id) => [id, true])) };
  }, [roadsOnMap, layerIds, shownLayers, avoidance, roadAvoidance]);
  // 道路の色を避け方ごとにしているか。している間は、出している道の層の道（凡例で隠した行を除く）を道の区分ごとの避け方の色で塗る。
  const [roadColoring, setRoadColoring] = useStoredState<RoadColoring>(
    "ridecompass:road-coloring",
    t("stored.roadColoring"),
    "class",
  );
  const byAvoidance = roadColoring === "avoidance" || roadsOnMap;
  const choice = useMemo(() => {
    // 道の線の層の行は、その層を出していて凡例で隠していない間に塗る。
    const roadLayerIds = new Set(roadLayers.map((layer) => layer.id));
    const shownInLayer = (row: AvoidanceRow) =>
      byAvoidance &&
      roadLayerIds.has(row.heading) &&
      layerVisibility[row.heading] === true &&
      !hiddenKeysOf(debouncedHidden, row.heading).includes(row.class_key);
    // 道の線の層に無い行（いつも通れない道）は、区分を塗っている層が1つでもある間、どの区分の道でも塗る（意味は自転車の通行規制の
    // 縞が示すので、道の凡例には並べない）。
    const painting = avoidance.rows.some((row) => shownInLayer(row));
    return avoidanceChoiceOf(
      avoidance,
      roadAvoidance,
      mapTheme,
      (row) => (roadLayerIds.has(row.heading) ? shownInLayer(row) : painting),
      hiddenLevelsOf(debouncedHidden),
    );
  }, [avoidance, roadAvoidance, mapTheme, byAvoidance, layerVisibility, debouncedHidden, roadLayers]);
  const footpath = useMemo(
    () =>
      byAvoidance && !hiddenLevelsOf(debouncedHidden).includes(FOOTPATH.avoidanceLevel)
        ? (levelPaintOf(avoidance, FOOTPATH.avoidanceLevel, mapTheme) ?? null)
        : null,
    [byAvoidance, avoidance, mapTheme, debouncedHidden],
  );
  const levelChecks = levelChecksOf(avoidance, mapTheme, hidden);

  return {
    /** 地図に出す層（「避け方の色で表示」が出した層を足したもの）。 */
    layerVisibility,
    byAvoidance,
    choice,
    /** 避け方を塗る行と、塗る段があるか。 */
    shown: choice.rows.some((row) => row.shown) && choice.levels.some((level) => level.shown),
    /** 段のチェックで塗らない段があるか（避け方ごとの間だけ）。 */
    levelsFiltered: byAvoidance && levelChecks.all !== true,
    /** 歩行者用の道に塗る段。避け方ごとでないか、段のチェックでその段を外していれば null。 */
    footpath,
    /** 一覧の凡例に添える避け方。避け方ごとでなければ無い。 */
    legend: byAvoidance
      ? { classesOf: (layerId: string) => classAvoidanceOf(avoidance, roadAvoidance, mapTheme, layerId), footpath }
      : undefined,
    control: {
      value: byAvoidance ? ("avoidance" as const) : ("class" as const),
      // 一覧で選んだ分け方は、「避け方の色で表示」より先に効かせる。
      onChange: (coloring: RoadColoring) => {
        setRoadColoring(coloring);
        setRoadsOnMap(false);
      },
      layerIds,
      levels: levelChecks.levels,
      allLevels: levelChecks.all,
      onLevelCheck: (level: AvoidanceLevel | null, on: boolean) =>
        setHidden((prev) => hiddenAfterLevelCheck(avoidance, prev, level, on)),
    },
    roadsOnMap: { pressed: roadsOnMap, onPressedChange: setRoadsOnMap },
    /** 「避け方の色で表示」を外す（一覧で層を出し入れしたとき。外さないと、地図にだけ出した層を一覧で隠せない）。 */
    releaseRoadsOnMap: () => setRoadsOnMap(false),
  };
}
