"use client";

import { useTranslations } from "next-intl";

import { Dot } from "@/components/ui/Dot/Dot";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import { WeightIcon } from "@/components/ui/icons/icons";
import { BanIcon } from "@/components/ui/icons/lucideIcons";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { AXIS_OFF, DISABLED_LABEL, countsCosts } from "@/lib/costPreference";
import { cn } from "@/lib/cn";
import type { CostPreference } from "@/types/route";
import { useBurdens } from "./useBurdens";

/** スマホの詳細設定の負荷。負荷ごとに分銅を積んだ列で、同じ幅の列を底をそろえて並べ、列の高さで重く見る度合いを比べさせる。先頭の総合は
 * 全部に掛かるので線で分け、総合が無効の間はほかの列を淡くする（選べるまま）。収まらない数なら横へ送る。 */
export default function BurdenStacks({
  costPreference,
  base,
  onChange,
}: {
  costPreference: CostPreference;
  /** 選んだプリセットの好み。これと違う負荷を、変えた負荷として見せる。 */
  base: CostPreference;
  onChange: (next: CostPreference) => void;
}) {
  const t = useTranslations();
  const { total, axes } = useBurdens();
  if (total === null) return null;
  const burdens = [total, ...axes];
  const axesUnused = !countsCosts(costPreference);
  const [totalLevels, axisLevels] = [total.levels.length, axes[0]?.levels.length ?? 0];
  return (
    // 行は上から、総合の列だけが使う空き（知らせを置く）・分銅・名前。高さが余れば分銅の段を広げ、段の数で配って総合の段とそろえる。
    <div
      className="text-caption grid flex-1 overflow-x-auto"
      style={{
        gridTemplateColumns: `repeat(${burdens.length}, minmax(3rem, 1fr))`,
        gridTemplateRows: `${totalLevels - axisLevels}fr ${axisLevels}fr auto`,
      }}
    >
      {burdens.map(({ key, label, shortLabel, description, scaleLabel, levels, valueOf, withValue }, column) => {
        const value = valueOf(costPreference);
        const changed = value !== valueOf(base);
        const at = levels.findIndex((level) => level.key === value);
        const isTotal = column === 0;
        const unused = axesUnused && !isTotal;
        return (
          <div
            key={key}
            className={cn(
              "grid grid-rows-subgrid justify-items-center",
              isTotal ? "row-span-3 row-start-1 border-r border-border" : "row-span-2 row-start-2",
              unused && "opacity-50",
            )}
            style={{ gridColumn: column + 1 }}
          >
            <ToggleGroup
              variant="bare"
              className={cn("flex w-full flex-col", isTotal && "row-span-2")}
              aria-label={changed ? t("route.detailsPicker.changedName", { name: scaleLabel }) : scaleLabel}
              usage={t("route.detailsPicker.weightUsage", { disabled: DISABLED_LABEL })}
              value={value}
              onValueChange={(next) => onChange(withValue(costPreference, next))}
            >
              {levels
                .map((level, index) => {
                  const on = level.off ? at === index : index <= at;
                  return (
                    <ToggleGroupItem
                      key={level.key}
                      value={level.key}
                      aria-label={level.label}
                      className={cn("flex-1", on ? "text-foreground" : "text-border-strong")}
                    >
                      {level.off ? <BanIcon size={14} /> : <WeightIcon filled={on} />}
                    </ToggleGroupItem>
                  );
                })
                // 重い段を上に置く（矢印キーの向きも見た目に合う）。
                .reverse()}
            </ToggleGroup>
            <span className="relative inline-flex self-start">
              <InfoPopover
                triggerAriaLabel={t("common.infoOf", { name: label })}
                triggerClassName={cn(
                  "text-caption items-start text-foreground shrink whitespace-normal underline decoration-dotted underline-offset-2",
                  // 数えない負荷は名前も淡くする（総合の無効で列ごと淡い間は重ねない）。
                  !unused && value === AXIS_OFF && "opacity-50",
                )}
                triggerContent={shortLabel ?? label}
              >
                {/* 列の名前は略すことがあるので、元の名前から出す。 */}
                <span className="block font-bold">{label}</span>
                <GuideText text={description} />
              </InfoPopover>
              {changed && <Dot tone="changed" placement="corner" className="-right-1.5 size-1.5" aria-hidden="true" />}
            </span>
          </div>
        );
      })}
      {axesUnused && axes.length > 0 && (
        <p role="status" className="col-start-2 -col-end-1 row-start-1 pl-1.5">
          {t("route.settings.axesUnused", { total: total.label, disabled: DISABLED_LABEL })}
        </p>
      )}
    </div>
  );
}
