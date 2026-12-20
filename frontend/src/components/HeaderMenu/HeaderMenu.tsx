"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { MoreMenu, MoreMenuItem } from "@/components/MoreMenu/MoreMenu";
import { Button, buttonVariants } from "@/components/ui/Button/Button";
import { LogIcon } from "@/components/ui/icons/icons";
import {
  CopyIcon,
  HelpIcon,
  IntroIcon,
  PrivacyIcon,
  RedrawMapIcon,
  RideLogIcon,
  TermsIcon,
} from "@/components/ui/icons/lucideIcons";
import { textVariants } from "@/components/ui/Text/Text";
import { Toggle } from "@/components/ui/Toggle/Toggle";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { cn } from "@/lib/cn";
import { getQueryClient } from "@/lib/queryClient";
import { readRideMetrics } from "@/lib/rideMetrics";
import { formatRideMetrics } from "@/lib/rideMetricsFormat";
import { frontendVersionQuery } from "@/services/versionApi";

interface HeaderMenuProps {
  /** デバッグログ項目自体の表示可否（デバッグモードのON/OFFは/adminで切り替える）。 */
  debugEnabled: boolean;
  debugConsoleOpen: boolean;
  onToggleDebugConsole: () => void;
  /** 説明を見る状態に入る（次に押した部品の使い方を出す）。 */
  onStartUsageGuide: () => void;
  /** 初めて開いたときに出す案内を、もう一度出す。 */
  onShowIntro: () => void;
  /** 押した人の地図だけを描き直す（ページを読み込み直すと生成したルートが消える）。 */
  onRedrawMap: () => void;
}

// ヘッダーの狭い幅に個別のボタンを並べず、常時出すのは1個のメニューアイコンにして、項目は押して開く中に置く。
export default function HeaderMenu({
  debugEnabled,
  debugConsoleOpen,
  onToggleDebugConsole,
  onStartUsageGuide,
  onShowIntro,
  onRedrawMap,
}: HeaderMenuProps) {
  const t = useTranslations("common");
  return (
    <MoreMenu label={t("headerMenu.label")} layer="header" usage={t("headerMenu.usage")}>
      <AppIdentity />
      {/* メニューを閉じきってから入る（開いたままだと、次に押す部品の上にメニューが残る）。 */}
      <MoreMenuItem afterClose onSelect={onStartUsageGuide} usage={t("headerMenu.usageGuideUsage")}>
        <HelpIcon />
        {t("headerMenu.usageGuide")}
      </MoreMenuItem>
      <MoreMenuItem onSelect={onShowIntro} usage={t("headerMenu.introUsage")}>
        <IntroIcon />
        {t("headerMenu.intro")}
      </MoreMenuItem>
      <Link href="/ride-log" className={buttonVariants({ variant: "menu" })} data-usage={t("headerMenu.rideLogUsage")}>
        <RideLogIcon />
        {t("headerMenu.rideLog")}
      </Link>
      <Link href="/terms" className={buttonVariants({ variant: "menu" })} data-usage={t("headerMenu.termsUsage")}>
        <TermsIcon />
        {t("terms")}
      </Link>
      <Link href="/privacy" className={buttonVariants({ variant: "menu" })} data-usage={t("headerMenu.privacyUsage")}>
        <PrivacyIcon />
        {t("privacy")}
      </Link>
      <RideMetricsCopy />
      {debugEnabled && (
        <Toggle
          variant="menu"
          onClick={onToggleDebugConsole}
          pressed={debugConsoleOpen}
          usage={t("headerMenu.debugConsoleUsage")}
        >
          <LogIcon />
          {t("headerMenu.debugConsole", { shown: String(debugConsoleOpen) })}
        </Toggle>
      )}
      {/* 描き直しは表示が欠けたときの直しで、ふだんの操作と分けて下に置く。 */}
      <hr className="my-0.5 border-border" />
      <MoreMenuItem onSelect={onRedrawMap} usage={t("headerMenu.redrawMapUsage")}>
        <RedrawMapIcon />
        {t("headerMenu.redrawMap")}
      </MoreMenuItem>
    </MoreMenu>
  );
}

/** 直近の走行の記録（`lib/rideMetrics.ts`）を写す行。メニューを開いたときに読む（走り終えてから開いて写す）。写したことは行の名前で見せるので、押しても閉じない。 */
function RideMetricsCopy() {
  const t = useTranslations("common.headerMenu");
  const { copied, error, copy } = useCopyToClipboard();
  const [rideMetrics] = useState(readRideMetrics);
  if (rideMetrics === null) return null;
  return (
    <>
      <Button variant="menu" usage={t("rideMetricsUsage")} onClick={() => copy(formatRideMetrics(rideMetrics))}>
        <CopyIcon />
        {t("rideMetrics", { copied: String(copied) })}
      </Button>
      {error !== null && <p className={textVariants({ variant: "error" })}>{error}</p>}
    </>
  );
}

// 版はコミットの頭8文字で出す（デプロイの記録・Pull Requestの画面と同じ長さ）。
const SHORT_COMMIT_LENGTH = 8;

/** メニューの頭の、アプリの名前と動いている版。版はメニューを開いたときに取る（このメニューは開いている間だけ中身を描く）。 */
function AppIdentity() {
  const t = useTranslations("common");
  const { data, error } = useQuery(frontendVersionQuery, getQueryClient());

  return (
    <div className="flex flex-col px-2 pt-1 pb-1.5">
      <p className={cn(textVariants({ variant: "heading" }), "m-0")}>{t("appName")}</p>
      {error && <p className={cn(textVariants({ variant: "error" }), "m-0")}>{error.message}</p>}
      {!data && !error && (
        <p className={cn(textVariants({ variant: "hint" }), "m-0")}>{t("headerMenu.versionLoading")}</p>
      )}
      {data &&
        (data.commit === null ? (
          <p className={cn(textVariants({ variant: "hint" }), "m-0")}>{t("headerMenu.localVersion")}</p>
        ) : (
          <p className={cn(textVariants({ variant: "hint" }), "m-0")}>
            {t("headerMenu.version")}{" "}
            <span className={textVariants({ variant: "code" })}>{data.commit.slice(0, SHORT_COMMIT_LENGTH)}</span>
          </p>
        ))}
    </div>
  );
}
