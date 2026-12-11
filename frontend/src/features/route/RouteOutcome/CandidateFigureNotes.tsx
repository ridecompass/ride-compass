"use client";

import { useTranslations } from "next-intl";

import { GuideText } from "@/components/ui/GuideText/GuideText";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import WarningText from "@/features/route/WarningText/WarningText";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";

/** 選んだ候補の所要時間の前提が崩れていることの注意（黙って短い所要時間を見せない）。`share`は、値が欠けて代わりの値で
 * 出した道のりの割合（0〜1、RouteCandidate.missing_travel_data_share）。丸めて1%以上のときだけ出す——0%を並べても判断の材料にならない。 */
export function MissingTravelDataNotice({ share }: { share: number | null }) {
  const t = useTranslations("route.outcome");
  const missingPct = share == null ? 0 : Math.round(share * 100);
  if (missingPct < 1) return null;
  return (
    <WarningText>
      {t("missingTravelData", {
        percent: String(missingPct),
        heading: routeGenerateConfig.missing_travel_data_heading,
      })}
      <InfoPopover triggerAriaLabel={t("missingTravelDataInfo")}>
        <p>
          <GuideText text={routeGenerateConfig.missing_travel_data_wording} />
        </p>
      </InfoPopover>
    </WarningText>
  );
}
