"use client";

import { useTranslations } from "next-intl";

import { GuideText } from "@/components/ui/GuideText/GuideText";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import WarningText from "@/features/route/WarningText/WarningText";
import { costAxisNamesNote, useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";

/** カードの数字と印の説明の(i)（見出しの行の候補の件数の隣に置く）。読み方だけを、項目ごとに箇条書きの1行か1文で言う。 */
export function CandidateFiguresInfo() {
  const t = useTranslations("route.outcome");
  const costAxes = useCostAxisCatalog();
  return (
    <InfoPopover triggerAriaLabel={t("figuresInfo")}>
      <p>
        <GuideText text={t("figuresGuide", { marks: t("marks") })} />
      </p>
      <p>{t("durationNote", { wording: routeGenerateConfig.duration_estimate_wording })}</p>
      <p>{t("burdenNote", { axes: costAxisNamesNote(costAxes), wording: routeGenerateConfig.penalty_wording })}</p>
      <p>{t("orderNote", { wording: routeGenerateConfig.candidate_order_wording })}</p>
    </InfoPopover>
  );
}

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
