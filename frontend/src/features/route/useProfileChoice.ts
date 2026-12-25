"use client";

import { useTranslations } from "next-intl";

import {
  profileDifferenceCount,
  STANDARD_PROFILE_SETTINGS,
  type ProfileSettings,
  type RouteProfileChoice,
} from "@/features/route/routeProfiles";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import { useClientConfig, useClientConfigSelect } from "@/hooks/useClientConfig";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import type { ClientConfigResponse } from "@/types/route";

/** プリセットが入れ替える生成の条件（負荷と道路）と、選んだプリセットの名前。 */
export type ProfileConditions = Pick<
  GenerationConditionsState,
  "costPreference" | "setCostPreference" | "roadAvoidance" | "setRoadAvoidance" | "profileName" | "setProfileName"
>;

/** 一覧の1つ。`name`が`null`なのは標準（ひな形の名前は運営が自由に付けるので、名前では見分けない）。 */
interface Profile extends ProfileSettings {
  name: string | null;
  label: string;
  /** 狭い所に出す名前。 */
  shortLabel: string;
  description: string;
}

const NO_PROFILES: readonly RouteProfileChoice[] = [];
const selectRouteProfiles = (response: ClientConfigResponse) => response.route_profiles;

/**
 * 選んだプリセット（標準か、運営が配るひな形）と、そこから自分で変えた項目の数。覚えた名前のひな形が配られていなければ、今の設定と
 * 同じひな形、それも無ければ標準を選んでいることにする。
 */
export function useProfileChoice(conditions: ProfileConditions) {
  const t = useTranslations("route");
  const served = useClientConfigSelect(selectRouteProfiles).data ?? NO_PROFILES;
  const rows = useClientConfig().roadClasses.avoidance.rows;
  const axisIds = useCostAxisCatalog().axes.map((axis) => axis.axisId);
  const standard: Profile = {
    ...STANDARD_PROFILE_SETTINGS,
    name: null,
    label: t("settings.standard"),
    shortLabel: t("settings.standard"),
    description: t("profilePicker.standardHint"),
  };
  const profiles = [
    standard,
    ...served.map((profile): Profile => ({
      ...profile,
      label: profile.name,
      shortLabel: profile.short_label ?? profile.name,
    })),
  ];
  const changesFrom = (profile: ProfileSettings) =>
    profileDifferenceCount(
      { cost_preference: conditions.costPreference, road_avoidance: conditions.roadAvoidance },
      profile,
      axisIds,
      rows,
    );
  const profile =
    profiles.find(({ name }) => name !== null && name === conditions.profileName) ??
    profiles.find((candidate) => changesFrom(candidate) === 0) ??
    standard;
  return {
    profiles,
    profile,
    changes: changesFrom(profile),
    /** 負荷と道路を、まとめて`next`の設定へ入れ替える。 */
    pick: (next: Profile) => {
      conditions.setProfileName(next.name);
      conditions.setCostPreference(next.cost_preference);
      conditions.setRoadAvoidance(next.road_avoidance);
    },
  };
}
