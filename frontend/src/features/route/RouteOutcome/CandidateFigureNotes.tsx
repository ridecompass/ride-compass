"use client";

import { useTranslations } from "next-intl";

import { GuideText } from "@/components/ui/GuideText/GuideText";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import { textVariants } from "@/components/ui/Text/Text";
import WarningText from "@/features/route/WarningText/WarningText";
import { formatKm } from "@/lib/numberFormat";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";

/** 選んだ候補の所要時間の前提が崩れていることの注意（黙って短い所要時間を見せない）。`share`は、値が欠けて代わりの値で
 * 出した道のりの割合（0〜1、RouteCandidate.missing_travel_data_share）。丸めて1%以上のときだけ出す——0%を並べても判断の材料にならない。 */
export function MissingTravelDataNotice({ share }: { share: number }) {
  const t = useTranslations("route.outcome");
  const missingPct = Math.round(share * 100);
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

/** 選んだ候補が、地図に描いた走りたい帯ごとに、近くを描いた向きに通った長さ（`ride_band_km`。帯を描いていなければ出さない）。
 * 帯は通る目安なので、通らなかった帯もそう書いて並べる（描いた線どおりに通ると思わせない）。 */
export function RideBandNote({ kms }: { kms: readonly number[] }) {
  const t = useTranslations("route.outcome");
  if (kms.length === 0) return null;
  const list = kms
    .map((km, index) => {
      const shown = formatKm(km);
      return t("rideBand", { number: String(index + 1), passed: String(Number(shown) > 0), km: shown });
    })
    .join("・");
  return (
    <p className={textVariants({ variant: "hint" })}>
      {t("rideBands", { list })}
      <InfoPopover triggerAriaLabel={t("rideBandsInfo")}>
        <p>{t("rideBandsGuide")}</p>
      </InfoPopover>
    </p>
  );
}
