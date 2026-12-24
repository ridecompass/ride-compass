"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import BottomSheet, { SheetOpenContent } from "@/components/BottomSheet/BottomSheet";
import { BackButton, Button, EDGE_START } from "@/components/ui/Button/Button";
import { SplitRow } from "@/components/ui/SplitRow/SplitRow";
import { GenerateSplitButton } from "@/features/route/RouteForm/RouteForm";
import { MobileSpliceSheet } from "@/features/route/RouteSplicePanel/RouteSplicePanel";
import { conditionsDirtyMark } from "@/features/route/GenerateRouteActions/conditionsDirtyMark";
import { ChangeConditionsIcon } from "@/components/ui/icons/lucideIcons";
import { cn } from "@/lib/cn";
import { DetailsBackButton, outcomeParts, type RoutePanelsProps } from "./RoutePanels";

/**
 * モバイルの地図の下の板。生成の前は「ルート設定」、候補が出たら「ルートの候補」の顔で出し、顔の間は見出しの行の
 * 「条件変更」「候補へ戻る」で移る。候補の顔の見出しの左は「条件変更」と「クリア」で、どちらも流れを前へ戻る操作として並べる。
 * 候補を作ったあとに条件を変えた間は、「条件変更」に「ルート生成」と同じ角の印を付ける（作り直す口を候補の顔に重ねない）。
 * 詳細設定も同じ板の顔で、左に「条件へ戻る」を置く（決めたらそのまま「ルート生成」を押せる）。
 * 走行中は、帯の「ルート」で出している間だけ出す。
 */
export function MobileRoutePanels(props: RoutePanelsProps) {
  const { panels, isMobile, route, details, onDetailsClose, conditionsBody, detailsBody } = props;
  const t = useTranslations();
  if (!isMobile || !panels.panelsShown) return null;
  const { results } = route;
  if (panels.spliceScreen) return <MobileSpliceSheet {...panels.spliceScreen} nameOf={results.nameOf} />;
  const sheetProps = { level: panels.sheetLevel, onLevelChange: panels.setSheetLevel };
  const generate = <GenerateSplitButton conditions={props.conditions} generation={route.generation} />;
  const settingsFace = panels.shownPanel === "routeSettings";
  const detailsFace = details === "open";
  let header: ReactNode;
  if (detailsFace) {
    header = <SplitRow start={<DetailsBackButton onClose={onDetailsClose} />} end={generate} />;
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
              onClick={() => panels.showRouteSettings()}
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
  // 条件は、候補の顔の間も隠すだけで同じ位置に残す（開いている地点の検索と打ちかけの文字を、顔が替わっても失わない）。
  return (
    <BottomSheet
      {...sheetProps}
      title={t(
        detailsFace ? "route.routeForm.details" : settingsFace ? "route.settingsTabs.label" : "route.outcome.list",
      )}
      header={header}
    >
      <div hidden={!settingsFace || detailsFace}>{conditionsBody}</div>
      {detailsFace && <SheetOpenContent>{detailsBody}</SheetOpenContent>}
      {outcome?.body}
    </BottomSheet>
  );
}
