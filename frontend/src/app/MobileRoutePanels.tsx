"use client";

import { useTranslations } from "next-intl";
import BottomSheet, { SheetOpenContent } from "@/components/BottomSheet/BottomSheet";
import { BackButton, Button, EDGE_START } from "@/components/ui/Button/Button";
import { SplitRow } from "@/components/ui/SplitRow/SplitRow";
import { Tabs } from "@/components/ui/Tabs/Tabs";
import RouteCountPicker from "@/features/route/GenerateRouteActions/RouteCountPicker";
import { GenerateSplitButton, type SettingsTab } from "@/features/route/RouteForm/RouteForm";
import { RouteOutcomeDetail } from "@/features/route/RouteOutcome/RouteOutcome";
import { MobileSpliceSheet } from "@/features/route/RouteSplicePanel/RouteSplicePanel";
import { ChangeConditionsIcon } from "@/components/ui/icons/lucideIcons";
import { textVariants } from "@/components/ui/Text/Text";
import { DetailsHeader, outcomeParts, type RoutePanelsProps } from "./RoutePanels";

/**
 * モバイルの地図の下の板。生成の前は「ルート設定」、候補が出たら「ルートの候補」の顔で出し、顔の間は見出しの行の
 * 「条件変更」「候補へ戻る」で移る。候補の顔の見出しの左は「条件変更」と「クリア」で、どちらも流れを前へ戻る操作として並べる。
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
  // 選んだ候補の詳細の顔。地図で区間を押したときも開く（その区間を、区間ごとの負荷で選んだ形で見せる）。地図は見えたままで、
  // 区間ごとの負荷と地図は連動する。
  if (panels.outcomeDetail || results.selectedRouteSegment !== null) {
    return (
      <BottomSheet
        {...sheetProps}
        title={t("route.outcome.list")}
        header={
          <SplitRow
            start={
              <BackButton
                usage={t("route.panels.backToOutcomeUsage")}
                onClick={() => {
                  panels.setOutcomeDetail(false);
                  results.selectSegment(null);
                }}
              >
                {t("route.panels.backToOutcome")}
              </BackButton>
            }
            end={
              results.shownCandidate && (
                <span className={textVariants({ variant: "heading" })}>
                  {results.nameOf(results.shownCandidate.id)}
                </span>
              )
            }
          />
        }
      >
        <SheetOpenContent>
          <RouteOutcomeDetail
            results={results}
            profileLayers={props.profileLayers}
            lens={props.lens}
            mapTheme={props.mapTheme}
          />
        </SheetOpenContent>
      </BottomSheet>
    );
  }
  const outcome = outcomeParts(props);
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
                className={EDGE_START}
                usage={t("route.panels.changeConditionsUsage")}
                onClick={() => panels.setMobileFace("routeSettings")}
              >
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
