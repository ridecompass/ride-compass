"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { Button, MapCtrlLabel } from "@/components/ui/Button/Button";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/Popover/Popover";
import { MapLockedIcon, MapUnlockedIcon } from "@/components/ui/icons/lucideIcons";
import { textVariants, tone } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";
import { surface } from "@/components/ui/surface";

/** ロックの間に鍵を押して出した「ロックを外す」を、選ばなければ閉じるまでの時間（ms）。 */
export const UNLOCK_CHOICE_MS = 5_000;

interface RideLockButtonProps {
  locked: boolean;
  onLock: () => void;
  onUnlock: () => void;
}

/** 走行モードの間、地図の右の列の走行モードのボタンの下に置く鍵のボタン。外れている間に押すと、地図への触れを受け付けないロックにする。
 * ロックの間は面の色と鍵の絵だけで示し、横に札を出さない（ロックの間ずっと地図を覆うため）。ロックの間に押すと横に「ロックを外す」を
 * 出し、それを押すと外す——離れた2か所を順に押させ、雨粒が続けて当たっても外れないようにする。選ばなければ時間で閉じる。 */
export default function RideLockButton({ locked, onLock, onUnlock }: RideLockButtonProps) {
  const t = useTranslations("ride.lock");
  const [choosing, setChoosing] = useState(false);
  if (!locked && choosing) setChoosing(false);
  useEffect(() => {
    if (!choosing) return;
    const timer = setTimeout(() => setChoosing(false), UNLOCK_CHOICE_MS);
    return () => clearTimeout(timer);
  }, [choosing]);

  return (
    <Popover open={choosing} onOpenChange={setChoosing}>
      <PopoverAnchor asChild>
        <Button
          variant="mapCtrl"
          size="mapCtrl"
          onClick={() => (locked ? setChoosing((open) => !open) : onLock())}
          aria-label={t("label")}
          aria-pressed={locked}
          aria-haspopup={locked ? "dialog" : undefined}
          aria-expanded={locked ? choosing : undefined}
          usage={t("usage", { unlock: t("unlock") })}
          className={cn(locked && `${surface.accent} ${tone.onAccent}`)}
        >
          {locked ? <MapLockedIcon /> : <MapUnlockedIcon />}
          <MapCtrlLabel>{t("label")}</MapCtrlLabel>
        </Button>
      </PopoverAnchor>
      <PopoverContent side="left" align="start" aria-label={t("unlockChoice")} className="flex flex-col gap-1.5">
        <Button
          variant="primary"
          size="md"
          onClick={() => {
            setChoosing(false);
            onUnlock();
          }}
          usage={t("unlockUsage")}
        >
          {t("unlock")}
        </Button>
        <p className={cn(textVariants({ variant: "hint" }), "text-center")}>
          {t("closesIn", { seconds: String(UNLOCK_CHOICE_MS / 1000) })}
        </p>
      </PopoverContent>
    </Popover>
  );
}
