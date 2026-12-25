"use client";

import { useTranslations } from "next-intl";
import { useMemo } from "react";

import { useStoredState } from "@/hooks/useStoredState";
import { STANDARD_COST_PREFERENCE } from "@/lib/costPreference";
import { STANDARD_ROAD_AVOIDANCE } from "@/lib/roadAvoidance";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import type { ChosenProfile } from "@/features/route/routeProfiles";
import { costPreferenceForAxes } from "@/features/route/costPreference";
import type { CostPreference, RoadAvoidanceOverride } from "@/types/route";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";

const LOOP_STORAGE_KEY = "ridecompass:loop";
const DISTANCE_TARGETED_STORAGE_KEY = "ridecompass:distance-targeted";
const DISTANCE_STORAGE_KEY = "ridecompass:distance-km";
const MAX_ROUTES_STORAGE_KEY = "ridecompass:max-routes";
const COST_PREFERENCE_STORAGE_KEY = "ridecompass:cost-preference";
const ROAD_AVOIDANCE_STORAGE_KEY = "ridecompass:road-avoidance";
const CHOSEN_PROFILE_STORAGE_KEY = "ridecompass:route-profile";

/** 端末に保存する生成の条件: 周回か・距離の目標を決めるか・距離・候補数・つまみと倍率・道ごとの避け方・選んだプリセット。 */
export function useStoredConditions() {
  const t = useTranslations();
  // 周回か（終点を出発地にする）。
  const [loop, setLoop] = useStoredState(LOOP_STORAGE_KEY, t("route.generation.stored.loop"), true);

  // 目的地へ向かうとき、距離の目標を決めるか。外すと距離を送らず、置いた地点へ良い道で向かう。周回の間は覚えておくだけで使わない。はじめは決めない。
  const [distanceChosen, setDistanceTargeted] = useStoredState(
    DISTANCE_TARGETED_STORAGE_KEY,
    t("route.generation.stored.distanceTargeted"),
    false,
  );

  // 距離の入力（文字列のまま）。表示中の候補を作った条件と比べて「生成条件が変更されています」を出すため、入力の形で持つ。
  const [distanceInput, setDistanceInput] = useStoredState(
    DISTANCE_STORAGE_KEY,
    t("route.generation.stored.distance"),
    "30",
  );
  // 候補数（文字列のまま、送るときに数へ）。
  const [maxRoutesInput, setMaxRoutesInput] = useStoredState(
    MAX_ROUTES_STORAGE_KEY,
    t("route.generation.stored.maxRoutes"),
    String(routeGenerateConfig.default_max_routes),
  );

  // 代償の全体に掛けるつまみと、費用の軸ごとの倍率。選んだまま送る（標準のままでも、標準として送る）。返すのは、今の軸の一覧に
  // 無い軸を捨てた値。
  const [storedCostPreference, setCostPreference] = useStoredState<CostPreference>(
    COST_PREFERENCE_STORAGE_KEY,
    t("route.generation.stored.costPreference"),
    STANDARD_COST_PREFERENCE,
  );
  const costAxisCatalog = useCostAxisCatalog();
  const costPreference = useMemo(
    () => costPreferenceForAxes(storedCostPreference, costAxisCatalog),
    [storedCostPreference, costAxisCatalog],
  );
  // 道の区分の行ごとに選んだ避け方。選んだ段だけを覚え、常に送る。
  const [roadAvoidance, setRoadAvoidance] = useStoredState<RoadAvoidanceOverride>(
    ROAD_AVOIDANCE_STORAGE_KEY,
    t("route.generation.stored.roadAvoidance"),
    STANDARD_ROAD_AVOIDANCE,
  );
  // 選んだプリセット（まだ無ければ`null`）。自分で変えた項目を、これとの差で見せる。生成には送らない。
  const [chosenProfile, setChosenProfile] = useStoredState<ChosenProfile | null>(
    CHOSEN_PROFILE_STORAGE_KEY,
    t("route.generation.stored.chosenProfile"),
    null,
  );

  return {
    loop,
    setLoop,
    /** 距離の目標を送るか（周回の間はいつも送る）。 */
    distanceTargeted: loop || distanceChosen,
    setDistanceTargeted,
    distanceInput,
    setDistanceInput,
    maxRoutesInput,
    setMaxRoutesInput,
    costPreference,
    setCostPreference,
    roadAvoidance,
    setRoadAvoidance,
    chosenProfile,
    setChosenProfile,
  };
}
