"use client";

import { useTranslations } from "next-intl";
import { Fragment, useState } from "react";

import { ValueTile } from "@/components/ValueChip/ValueChip";
import { Button } from "@/components/ui/Button/Button";
import { Dot } from "@/components/ui/Dot/Dot";
import { DisclosureMark, ForwardMark } from "@/components/ui/icons/marks";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { textVariants } from "@/components/ui/Text/Text";
import { RadioMark, ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { type ProfileConditions, useProfileChoice } from "@/features/route/useProfileChoice";

// 一覧の値。ひな形の名前は運営が自由に付けるので、標準の値と重ならないよう接頭辞を付ける。
const valueOf = (name: string | null) => (name === null ? "standard" : `profile:${name}`);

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
 * 帯の「プリセット」の区画。押すと負荷と道路のプリセットの一覧（標準・配るひな形）を開き、選ぶと負荷と道路をまとめて入れ替えて閉じる。
 * 選んだあとに自分で変えた間は、区画に点を、一覧の名前に件数を添え、その下に元に戻す口を置く。
 * ほとんどの人は選ぶだけで済むので、1つずつ決める詳細設定への口は一覧の末に控えめに置く。
 */
export default function RouteProfilePicker({
  conditions,
  onOpenDetails,
}: {
  conditions: ProfileConditions;
  onOpenDetails: () => void;
}) {
  const t = useTranslations("route");
  const { profiles, listed, chosen, changes, labelOf, pick } = useProfileChoice(conditions);
  const [open, setOpen] = useState(false);
  const count = String(changes);
  const name = labelOf(listed);
  const chosenName = changes > 0 ? t("profilePicker.changedName", { name, count }) : name;
  const label = t("profilePicker.value", { name: chosenName });
  const pickAndClose = (profile: typeof listed) => {
    pick(profile);
    setOpen(false);
  };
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
              <span className="-my-1 min-w-0 truncate py-1">{listed.short_label ?? name}</span>
              {changes > 0 && <Dot tone="changed" className="size-1.5 self-start" aria-hidden="true" />}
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
          value={valueOf(listed.name)}
          // 選んでいる行を押すと、配り直された中身に入れ替える（自分で変えた間は、変えた分を黙って消さないよう何もしない）。
          deselectable={changes === 0}
          onValueChange={(value) => pickAndClose(profiles.find(({ name }) => valueOf(name) === value) ?? listed)}
          aria-label={label}
          usage={t("profilePicker.usage")}
        >
          {profiles.map((profile) => (
            <Fragment key={valueOf(profile.name)}>
              <ProfileRow
                value={valueOf(profile.name)}
                name={profile === listed ? chosenName : labelOf(profile)}
                description={profile.description}
              />
              {profile === listed && changes > 0 && (
                <Button
                  variant="text"
                  size="sm"
                  className="self-start pl-6"
                  usage={t("profilePicker.revertUsage")}
                  onClick={() => pickAndClose(chosen)}
                >
                  {t("profilePicker.revert", { count })}
                </Button>
              )}
            </Fragment>
          ))}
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
