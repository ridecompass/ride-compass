"use client";

import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/Button/Button";
import { calloutVariants } from "@/components/ui/Callout/Callout";
import { RetryIcon } from "@/components/ui/icons/lucideIcons";
import { textVariants } from "@/components/ui/Text/Text";
import { clientConfigFetchFailure, useClientConfig } from "@/hooks/useClientConfig";
import { costAxisCatalogFetchFailure, useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { cn } from "@/lib/cn";
import { CLIENT_CONFIG_LABEL } from "@/services/clientConfigApi";
import { COST_AXIS_CATALOG_LABEL } from "@/services/costAxisCatalogApi";
import type { FetchFailure } from "@/types/fetchFailure";

/** 配られる項目を取れない・待っている間の知らせ。項目の並ばない理由と、取れていなければ何が起きるか・再試行を見せる。 */
function CatalogNotice({ label, loaded, failure }: { label: string; loaded: boolean; failure: FetchFailure | null }) {
  const t = useTranslations();
  if (loaded) return null;
  if (failure === null) {
    return <p className={textVariants({ variant: "hint" })}>{t("route.settings.loading", { label })}</p>;
  }
  return (
    <p
      className={cn(calloutVariants({ tone: "warning" }), "text-caption flex flex-wrap items-center gap-2")}
      role="status"
    >
      <span>{t("route.settings.fetchFailed", { label, effect: failure.effect })}</span>
      <Button usage={t("route.settings.retryUsage", { label })} variant="warning" onClick={failure.onRetry}>
        <RetryIcon />
        {t("common.retry")}
      </Button>
    </p>
  );
}

/** 負荷の項目（費用の軸の一覧）の知らせ。 */
export function CostCatalogNotice() {
  const catalog = useCostAxisCatalog();
  return (
    <CatalogNotice
      label={COST_AXIS_CATALOG_LABEL}
      loaded={catalog.loaded}
      failure={costAxisCatalogFetchFailure(catalog)}
    />
  );
}

/** 道路の項目（画面の設定が配る道の区分）の知らせ。 */
export function RoadCatalogNotice() {
  const config = useClientConfig();
  return (
    <CatalogNotice label={CLIENT_CONFIG_LABEL} loaded={config.loaded} failure={clientConfigFetchFailure(config)} />
  );
}
