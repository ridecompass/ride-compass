"use client";

import { useTranslations } from "next-intl";

import { GuideText } from "@/components/ui/GuideText/GuideText";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import { textVariants } from "@/components/ui/Text/Text";
import WarningText from "@/features/route/WarningText/WarningText";
import { cn } from "@/lib/cn";
import { formatDurationShort, formatMinutes } from "@/lib/duration";
import { recommendationReason } from "@/lib/routePenalty";
import { signMark } from "@/lib/numberFormat";
import type { ReasonTerm } from "@/lib/routePenalty";
import type { RouteCandidate } from "@/types/route";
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

/** 選んだ候補が、地図に描いた走りたい帯ごとに、近くを描いた向きに通った長さ（`ride_band_km`。帯を描いていなければ出さない）。
 * 帯は通る目安なので、通らなかった帯もそう書いて並べる（描いた線どおりに通ると思わせない）。 */
export function RideBandNote({ kms }: { kms: readonly number[] }) {
  const t = useTranslations("route.outcome");
  if (kms.length === 0) return null;
  const list = kms
    .map((km, index) => {
      const shown = km.toFixed(1);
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

/** 項の名前は、同じ値を出す所の語を引く（カードの所要時間・負荷、区間の負荷の内訳の好む・避ける道）。 */
const REASON_LABEL = {
  duration: "route.figures.duration",
  burden: "route.figures.burden",
  avoidance: "route.segment.burdenAvoidance",
  rideBand: "route.outcome.reason.rideBand",
  uturn: "route.outcome.reason.uturn",
} as const satisfies Record<ReasonTerm, string>;

/** 選んだ候補の、おすすめの順を決めた費用の内訳の1行（`lib/routePenalty.ts: recommendationReason`）。 */
export function RecommendationReason({ route }: { route: RouteCandidate }) {
  const t = useTranslations("route.outcome.reason");
  const label = useTranslations();
  const reason = recommendationReason(route);
  if (reason === null) return null;
  const [first, ...rest] = reason.terms;
  const terms = [
    t("first", { label: label(REASON_LABEL[first.term]), value: formatDurationShort(first.seconds) }),
    ...rest.map(({ term, seconds }) =>
      t("term", {
        sign: signMark(seconds) || "+",
        label: label(REASON_LABEL[term]),
        value: formatMinutes(Math.abs(seconds)),
      }),
    ),
  ].join(" ");
  const total = formatMinutes(reason.totalSeconds);
  const text =
    reason.perKmSeconds === null
      ? t("line", { terms, total })
      : t("perKm", {
          terms,
          total,
          perKm: String(Math.round(reason.perKmSeconds)),
          unit: routeGenerateConfig.lens_unit,
        });
  return <p className={cn(textVariants({ variant: "hint" }), "m-0")}>{text}</p>;
}
