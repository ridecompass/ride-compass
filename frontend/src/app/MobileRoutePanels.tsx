"use client";

import { useTranslations } from "next-intl";
import BottomSheet from "@/components/BottomSheet/BottomSheet";
import { BackButton, Button, EDGE_START } from "@/components/ui/Button/Button";
import { Dot } from "@/components/ui/Dot/Dot";
import { SplitRow } from "@/components/ui/SplitRow/SplitRow";
import { Tabs } from "@/components/ui/Tabs/Tabs";
import RouteCountPicker from "@/features/route/GenerateRouteActions/RouteCountPicker";
import { GenerateSplitButton, type SettingsTab } from "@/features/route/RouteForm/RouteForm";
import { MobileSpliceSheet } from "@/features/route/RouteSplicePanel/RouteSplicePanel";
import { CONDITIONS_DIRTY_TEXT } from "@/features/route/useRouteGeneration";
import { ChangeConditionsIcon } from "@/components/ui/icons/lucideIcons";
import { cn } from "@/lib/cn";
import { DetailsHeader, outcomeParts, type RoutePanelsProps } from "./RoutePanels";

/**
 * モバイルの地図の下の板。生成の前は「ルート設定」、候補が出たら「ルートの候補」の顔で出し、顔の間は見出しの行の
 * 「条件変更」「候補へ戻る」で移る。候補の顔の見出しの左は「条件変更」と「クリア」で、どちらも流れを前へ戻る操作として並べる。
 * 候補を作ったあとに条件を変えた間は、「条件変更」に「ルート生成」と同じ角の印を付ける（作り直す口を候補の顔に重ねない）。
 * 走行中は、帯の「ルート」で出している間だけ出す。
 */
export function MobileRoutePanels(props: RoutePanelsProps) {
  const { panels, isMobile, route, settingsTab, onSettingsTabChange, conditionsBody, detailsBody } = props;
  const t = useTranslations();
  if (!isMobile || !panels.panelsShown) return null;
  const { results } = route;
  if (panels.spliceScreen) return <MobileSpliceSheet {...panels.spliceScreen} nameOf={results.nameOf} />;
  const sheetProps = { level: panels.sheetLevel, onLevelChange: panels.setSheetLevel };
  if (panels.mobileFace === "routeSettings") {
    const backToOutcome = results.hasRoutes && (
      <BackButton usage={t("route.panels.backToOutcomeUsage")} onClick={() => panels.setMobileFace("routeOutcome")}>
        {t("route.panels.backToOutcomeCount", { count: String(results.routes.length) })}
      </BackButton>
    );
    const generate = <GenerateSplitButton conditions={props.conditions} generation={route.generation} />;
    // どの段でも、一番上の行の右に「▼周回｜ルート生成」を置く。条件の顔は左に候補へ戻る口を置く。詳細設定の顔は「詳細設定」から
    // 開き、左の戻る口で条件の顔へ戻る。戻る口が2つ並ばないよう、この顔では候補へ戻る口を出さない。条件は詳細設定の間も隠すだけで
    // 残す（探しかけの地点の下書きを失わない）。詳細設定の中身も、条件の顔の間はタブが隠す。
    const details = settingsTab !== "generate";
    return (
      <Tabs value={settingsTab} onValueChange={(value) => onSettingsTabChange(value as SettingsTab)}>
        <BottomSheet
          {...sheetProps}
          title={t("route.settingsTabs.label")}
          header={
            details ? (
              <DetailsHeader
                onSettingsTabChange={onSettingsTabChange}
                generate={generate}
                end={<RouteCountPicker routeCount={props.conditions} named />}
              />
            ) : (
              <SplitRow start={backToOutcome || undefined} end={generate} />
            )
          }
        >
          <div hidden={details}>{conditionsBody}</div>
          {detailsBody}
        </BottomSheet>
      </Tabs>
    );
  }
  const outcome = outcomeParts(props);
  const dirty = route.generation.conditionsDirty;
  return (
    <BottomSheet
      {...sheetProps}
      title={t("route.outcome.list")}
      header={
        <SplitRow
          start={
            <>
              <Button
                variant="text"
                size="sm"
                className={cn("relative", EDGE_START)}
                aria-label={
                  dirty ? t("route.panels.changeConditionsDirty", { dirty: CONDITIONS_DIRTY_TEXT }) : undefined
                }
                usage={t("route.panels.changeConditionsUsage")}
                onClick={() => panels.setMobileFace("routeSettings")}
              >
                {dirty && <Dot tone="warning" placement="corner" aria-hidden="true" />}
                <ChangeConditionsIcon />
                {t("route.panels.changeConditions")}
              </Button>
              {outcome.clear}
            </>
          }
          end={outcome.actions}
        />
      }
    >
      {outcome.body}
    </BottomSheet>
  );
}
