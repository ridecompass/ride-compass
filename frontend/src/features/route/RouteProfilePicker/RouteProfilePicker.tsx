"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { Button } from "@/components/ui/Button/Button";
import { DisclosureMark } from "@/components/ui/icons/marks";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { textVariants } from "@/components/ui/Text/Text";
import { RadioMark, ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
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

// 一覧の値。ひな形の名前は運営が自由に付けるので、標準・カスタムの値と重ならないよう接頭辞を付ける。
const STANDARD_VALUE = "standard";
const CUSTOM_VALUE = "custom";
const profileValue = (name: string) => `profile:${name}`;
const NO_PROFILES: readonly RouteProfileChoice[] = [];

const selectRouteProfiles = (response: ClientConfigResponse) => response.route_profiles;

/** プリセットが入れ替える生成の条件（負荷と道路）。 */
export type ProfileConditions = Pick<
  GenerationConditionsState,
  "costPreference" | "setCostPreference" | "roadAvoidance" | "setRoadAvoidance"
>;

/** 負荷と道路の今の設定が、標準からいくつ変わっているか（配るプリセットの有無に依らない）。 */
export function useStandardChanges(conditions: ProfileConditions) {
  const rows = useClientConfig().roadClasses.avoidance.rows;
  const axisIds = useCostAxisCatalog().axes.map((axis) => axis.axisId);
  const current: ProfileSettings = {
    cost_preference: conditions.costPreference,
    road_avoidance: conditions.roadAvoidance,
  };
  return profileDifferenceCount(current, STANDARD_PROFILE_SETTINGS, axisIds, rows);
}

/**
 * 今の設定がどのプリセットか。選んだひな形を別に覚えず、今の設定と一致するもの（標準を先に見る）から導き、どれとも違えば
 * カスタムにする。配るひな形が無ければ null（選び手を出さない）。
 */
function useProfileChoice(conditions: ProfileConditions) {
  const t = useTranslations("route");
  const profiles = useClientConfigSelect(selectRouteProfiles).data ?? NO_PROFILES;
  const rows = useClientConfig().roadClasses.avoidance.rows;
  const axisIds = useCostAxisCatalog().axes.map((axis) => axis.axisId);
  const standardChanges = useStandardChanges(conditions);
  if (profiles.length === 0) return null;

  const current: ProfileSettings = {
    cost_preference: conditions.costPreference,
    road_avoidance: conditions.roadAvoidance,
  };
  const matched =
    standardChanges === 0
      ? undefined
      : profiles.find((profile) => profileDifferenceCount(current, profile, axisIds, rows) === 0);
  const custom = standardChanges > 0 && matched === undefined;
  return {
    profiles,
    standardChanges,
    custom,
    value: standardChanges === 0 ? STANDARD_VALUE : matched ? profileValue(matched.name) : CUSTOM_VALUE,
    name: standardChanges === 0 ? t("settings.standard") : (matched?.name ?? t("profilePicker.custom")),
    /** ひな形か標準を選んで、負荷と道路をまとめてその設定へ入れ替える。 */
    pick: (value: string) => {
      const settings =
        value === STANDARD_VALUE
          ? STANDARD_PROFILE_SETTINGS
          : profiles.find(({ name }) => profileValue(name) === value);
      if (settings === undefined) return;
      conditions.setCostPreference(settings.cost_preference);
      conditions.setRoadAvoidance(settings.road_avoidance);
    },
  };
}

/** 一覧の1行: 名前と、その下に場面の説明。 */
function ProfileRow({ value, name, description }: { value: string; name: string; description?: string }) {
  return (
    <ToggleGroupItem value={value} aria-label={name} aria-description={description || undefined}>
      <RadioMark />
      <span className="flex min-w-0 flex-col">
        <span>{name}</span>
        {description && <span className={textVariants({ variant: "hint" })}>{description}</span>}
      </span>
    </ToggleGroupItem>
  );
}

/**
 * 「プリセット {名前} ▾」。押すと負荷と道路のプリセットの一覧（標準・配るひな形・今の設定がどれとも違えば押された形のカスタム）を開き、
 * 選ぶと負荷と道路をまとめて入れ替えて閉じる（形は候補数の選び手`features/route/GenerateRouteActions/RouteCountPicker.tsx: RouteCountPicker`にそろえる）。
 */
export default function RouteProfilePicker({ conditions }: { conditions: ProfileConditions }) {
  const t = useTranslations("route");
  const choice = useProfileChoice(conditions);
  const [open, setOpen] = useState(false);
  if (choice === null) return null;
  const label = t("profilePicker.value", { name: choice.name });
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" usage={t("profilePicker.buttonUsage")}>
          {label}
          <DisclosureMark className="text-muted" />
        </Button>
      </PopoverTrigger>
      <PopoverContent scroll className="w-[min(24rem,calc(100vw-1.5rem))] px-3 py-2.5" side="bottom" align="start">
        {/* 一覧の読み上げの名前は、開いたボタンの語にする。 */}
        <ToggleGroup
          variant="radioList"
          value={choice.value}
          onValueChange={(value) => {
            choice.pick(value);
            setOpen(false);
          }}
          aria-label={label}
          usage={t("profilePicker.usage")}
        >
          <ProfileRow
            value={STANDARD_VALUE}
            name={t("settings.standard")}
            description={t("profilePicker.standardUsage")}
          />
          {choice.profiles.map((profile) => (
            <ProfileRow
              key={profile.name}
              value={profileValue(profile.name)}
              name={profile.name}
              description={profile.description}
            />
          ))}
          {choice.custom && (
            <ProfileRow
              value={CUSTOM_VALUE}
              name={t("profilePicker.customChanged", { count: String(choice.standardChanges) })}
            />
          )}
        </ToggleGroup>
      </PopoverContent>
    </Popover>
  );
}
