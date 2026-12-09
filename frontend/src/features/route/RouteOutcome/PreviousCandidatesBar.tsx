"use client";

import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/Button/Button";
import { Callout } from "@/components/ui/Callout/Callout";
import { SplitRow } from "@/components/ui/SplitRow/SplitRow";
import { suggestedConditionName } from "@/features/route/savedConditions";
import type { useRoutePlanner } from "@/features/route/useRoutePlanner";

/** 作り直したあとに板の上へ出す1行。いまの候補が新しく作ったものだと示し、作り直す前の候補へ戻す口を置く（戻せないときは出さない）。 */
export default function PreviousCandidatesBar({ previous }: Pick<ReturnType<typeof useRoutePlanner>, "previous">) {
  const t = useTranslations("route.previousCandidates");
  if (previous === null) return null;
  return (
    <Callout>
      <SplitRow
        start={t("fresh", {
          count: String(previous.count),
          conditions: suggestedConditionName(previous.generated.snapshot),
        })}
        end={
          <Button variant="text" size="sm" usage={t("restoreUsage")} onClick={previous.restore}>
            {t("restore")}
          </Button>
        }
      />
    </Callout>
  );
}
