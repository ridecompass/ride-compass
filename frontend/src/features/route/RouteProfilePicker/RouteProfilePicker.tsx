"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { ValueTile } from "@/components/ValueChip/ValueChip";
import { Button } from "@/components/ui/Button/Button";
import { DisclosureMark, ForwardMark } from "@/components/ui/icons/marks";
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

/**
 * 今の設定がどのプリセットか。選んだひな形を別に覚えず、今の設定と一致するもの（標準を先に見る）から導き、どれとも違えば
 * カスタムにする。
 */
function useProfileChoice(conditions: ProfileConditions) {
  const t = useTranslations("route");
  const profiles = useClientConfigSelect(selectRouteProfiles).data ?? NO_PROFILES;
  const rows = useClientConfig().roadClasses.avoidance.rows;
  const axisIds = useCostAxisCatalog().axes.map((axis) => axis.axisId);
  const current: ProfileSettings = {
    cost_preference: conditions.costPreference,
    road_avoidance: conditions.roadAvoidance,
  };
  const standardChanges = profileDifferenceCount(current, STANDARD_PROFILE_SETTINGS, axisIds, rows);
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
 * 帯の「プリセット」の区画。押すと負荷と道路のプリセットの一覧（標準・配るひな形・今の設定がどれとも違えば押された形のカスタム）を開き、
 * 選ぶと負荷と道路をまとめて入れ替えて閉じる。ほとんどの人は選ぶだけで済むので、1つずつ決める詳細設定への口は一覧の末に控えめに置く。
 */
export default function RouteProfilePicker({
  conditions,
  onOpenDetails,
}: {
  conditions: ProfileConditions;
  onOpenDetails: () => void;
}) {
  const t = useTranslations("route");
  const choice = useProfileChoice(conditions);
  const [open, setOpen] = useState(false);
  const label = t("profilePicker.value", { name: choice.name });
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <ValueTile
          className="shrink"
          caption={t("profilePicker.caption")}
          value={
            // 字より高い印で区画が高くならないよう、字の高さに固定する。
            <span className="inline-flex h-[1em] min-w-0 items-center gap-0.5">
              {/* 省くための切り取りで字の上下が欠けないよう、行の高さを変えずに内の余白を足す。 */}
              <span className="-my-1 min-w-0 truncate py-1">{choice.name}</span>
              <DisclosureMark />
            </span>
          }
          aria-label={label}
          usage={t("profilePicker.buttonUsage")}
        />
      </PopoverTrigger>
      <PopoverContent scroll className="w-[min(24rem,calc(100vw-1.5rem))] px-3 py-2.5" side="top" align="end">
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
            description={t("profilePicker.standardHint")}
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
        <div className="mt-1 border-t border-border pt-1">
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-between text-muted"
            usage={t("profilePicker.detailsUsage")}
            onClick={() => {
              setOpen(false);
              onOpenDetails();
            }}
          >
            {t("profilePicker.openDetails", { details: t("routeForm.details") })}
            <ForwardMark />
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
