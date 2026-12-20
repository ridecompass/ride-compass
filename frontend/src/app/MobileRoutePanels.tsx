"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import BottomSheet from "@/components/BottomSheet/BottomSheet";
import { BackButton, Button, EDGE_START } from "@/components/ui/Button/Button";
import { SplitRow } from "@/components/ui/SplitRow/SplitRow";
import { Tabs } from "@/components/ui/Tabs/Tabs";
import { GenerateSplitButton, type SettingsTab } from "@/features/route/RouteForm/RouteForm";
import { MobileSpliceSheet } from "@/features/route/RouteSplicePanel/RouteSplicePanel";
import { conditionsDirtyMark } from "@/features/route/GenerateRouteActions/conditionsDirtyMark";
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
  const generate = <GenerateSplitButton conditions={props.conditions} generation={route.generation} />;
  const settingsFace = panels.shownPanel === "routeSettings";
  // 詳細設定の顔は「詳細設定」から開き、左の戻る口で条件の顔へ戻る。戻る口が2つ並ばないよう、この顔では候補へ戻る口を出さない。
  const details = settingsFace && settingsTab !== "generate";
  let header: ReactNode;
  if (details) {
    header = (
      <DetailsHeader onSettingsTabChange={onSettingsTabChange} generate={generate} conditions={props.conditions} />
    );
  } else if (settingsFace) {
    const backToOutcome = results.hasRoutes && (
      <BackButton usage={t("route.panels.backToOutcomeUsage")} onClick={() => panels.choosePanel("routeOutcome")}>
        {t("route.panels.backToOutcomeCount", { count: String(results.routes.length) })}
      </BackButton>
    );
    // どの段でも、一番上の行の右に「▼周回｜ルート生成」を置く。条件の顔は左に候補へ戻る口を置く。
    header = <SplitRow start={backToOutcome || undefined} end={generate} />;
  }
  const outcome = settingsFace ? null : outcomeParts(props);
  if (outcome) {
    const dirty = conditionsDirtyMark(route.generation.conditionsDirty, t("route.panels.changeConditions"));
    header = (
      <SplitRow
        start={
          <>
            <Button
              variant="text"
              size="sm"
              className={cn(dirty.className, EDGE_START)}
              aria-label={dirty["aria-label"]}
              usage={t("route.panels.changeConditionsUsage")}
              onClick={() => panels.choosePanel("routeSettings")}
            >
              {dirty.dot}
              <ChangeConditionsIcon />
              {t("route.panels.changeConditions")}
            </Button>
            {outcome.clear}
          </>
        }
        end={outcome.actions}
      />
    );
  }
  // 条件は、詳細設定と候補の顔の間も隠すだけで同じ位置に残す（開いている地点の検索と打ちかけの文字を、顔が替わっても失わない）。
  // 詳細設定の中身も、条件の顔の間はタブが隠す。詳細設定の閉じた段は、見出しの2行だけにする（タブの中身はどれも隠すので、
  // 中身の枠を出さない）。
  return (
    <Tabs value={settingsTab} onValueChange={(value) => onSettingsTabChange(value as SettingsTab)}>
      <BottomSheet
        {...sheetProps}
        closedBody={!details}
        title={t(settingsFace ? "route.settingsTabs.label" : "route.outcome.list")}
        header={header}
      >
        <div hidden={!settingsFace || details}>{conditionsBody}</div>
        {outcome ? outcome.body : detailsBody}
      </BottomSheet>
    </Tabs>
  );
}
