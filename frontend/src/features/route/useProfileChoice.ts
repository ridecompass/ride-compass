"use client";

import { useTranslations } from "next-intl";

import {
  type ChosenProfile,
  profileDifferenceCount,
  STANDARD_PROFILE_SETTINGS,
  type ProfileSettings,
} from "@/features/route/routeProfiles";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import { useClientConfig, useClientConfigSelect } from "@/hooks/useClientConfig";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import type { ClientConfigResponse, CostPreference, RoadAvoidanceOverride } from "@/types/route";

/** プリセットが入れ替える生成の条件（負荷と道路）と、選んだプリセット。 */
export type ProfileConditions = Pick<
  GenerationConditionsState,
  "costPreference" | "setCostPreference" | "roadAvoidance" | "setRoadAvoidance" | "chosenProfile" | "setChosenProfile"
>;

const selectRouteProfiles = (response: ClientConfigResponse) => response.route_profiles;

/**
 * 選んだプリセット（標準か、運営が配るひな形）と、選んだときの設定から自分で変えた項目の数。まだ選んでいない端末では、今の設定と
 * 同じもの（標準を先に見る。無ければ標準）を選んだことにし、最初に自分で変えるときに覚える。
 */
export function useProfileChoice(conditions: ProfileConditions) {
  const t = useTranslations("route");
  const served = useClientConfigSelect(selectRouteProfiles).data;
  const rows = useClientConfig().roadClasses.avoidance.rows;
  const axisIds = useCostAxisCatalog().axes.map((axis) => axis.axisId);
  const { chosenProfile, setChosenProfile } = conditions;
  const current: ProfileSettings = {
    cost_preference: conditions.costPreference,
    road_avoidance: conditions.roadAvoidance,
  };
  const changesFrom = (settings: ProfileSettings) => profileDifferenceCount(current, settings, axisIds, rows);
  const standard: ChosenProfile = {
    ...STANDARD_PROFILE_SETTINGS,
    name: null,
    short_label: null,
    description: t("profilePicker.standardHint"),
  };
  const offered = [standard, ...(served ?? [])];
  const loaded = served !== undefined && axisIds.length > 0;
  const presumed = loaded
    ? (offered.find((profile) => changesFrom(profile) === 0) ?? standard)
    : // 一覧が届くまでは、何も変えていない標準として見せる。
      { ...standard, ...current };
  const chosen = chosenProfile ?? presumed;
  const listed = offered.find(({ name }) => name === chosen.name);
  const rememberPresumed = () => {
    if (chosenProfile === null && loaded) setChosenProfile(presumed);
  };
  return {
    /** 一覧。選んだひな形が今は配られていなければ、覚えているものを末に置く。 */
    profiles: listed ? offered : [...offered, chosen],
    /** 選んだものの、今の一覧の中身（名前・説明は配り直されたもの）。 */
    listed: listed ?? chosen,
    /** 選んだもの（選んだときの中身）。 */
    chosen,
    changes: changesFrom(chosen),
    labelOf: (profile: ChosenProfile) => profile.name ?? t("settings.standard"),
    /** 負荷・道路を1項目ずつ変える。 */
    setCostPreference: (next: CostPreference) => {
      rememberPresumed();
      conditions.setCostPreference(next);
    },
    setRoadAvoidance: (next: RoadAvoidanceOverride) => {
      rememberPresumed();
      conditions.setRoadAvoidance(next);
    },
    /** 負荷と道路を、まとめて`next`の設定へ入れ替える。 */
    pick: (next: ChosenProfile) => {
      setChosenProfile(next);
      conditions.setCostPreference(next.cost_preference);
      conditions.setRoadAvoidance(next.road_avoidance);
    },
  };
}
