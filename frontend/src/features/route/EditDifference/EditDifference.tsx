"use client";

import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/Button/Button";
import { cardVariants } from "@/components/ui/Card/Card";
import { ShowOriginIcon } from "@/components/ui/icons/lucideIcons";
import { textVariants } from "@/components/ui/Text/Text";
import { MetricDelta } from "@/features/route/MetricDelta/MetricDelta";
import { metricDifferences } from "@/features/route/routeEditDiff";
import { cn } from "@/lib/cn";
import type { RouteCandidate } from "@/types/route";

interface EditDifferenceProps {
  /** 元にしたルートの一覧での名前（例: `候補2`・`編集1`）。 */
  originName: string;
  origin: RouteCandidate;
  edited: RouteCandidate;
  /** 元のルートへ切り替える。 */
  onShowOrigin: () => void;
}

/** 編集で作ったルートの、元のルートとの差（所要時間・距離・負荷）と、元のルートへ切り替えるボタン。どこを変えたかは地図が見せる。 */
export default function EditDifference({ originName, origin, edited, onShowOrigin }: EditDifferenceProps) {
  const t = useTranslations("route");
  const [distance, duration, burden] = metricDifferences(origin, edited);
  const title = t("editDiff.title", { name: originName });

  return (
    <section
      className={cn(cardVariants({ variant: "muted" }), "flex flex-wrap items-center justify-between gap-x-3 gap-y-1")}
      aria-label={title}
    >
      <div className="whitespace-nowrap">
        <h3 className={cn(textVariants({ variant: "hint" }), "m-0 font-normal")}>{title}</h3>
        <p className="text-body m-0 flex gap-x-2.5 tabular-nums">
          <MetricDelta metric={duration} /> <MetricDelta metric={distance} />{" "}
          <span>
            {t("figures.burden")}
            <MetricDelta metric={burden} />
          </span>
        </p>
      </div>
      <Button onClick={onShowOrigin} usage={t("editDiff.showOriginUsage")}>
        <ShowOriginIcon />
        {t("editDiff.showOrigin", { name: originName })}
      </Button>
    </section>
  );
}
