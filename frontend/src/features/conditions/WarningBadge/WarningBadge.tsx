"use client";

import type { components } from "@/types/generated/api";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { NotFetchedIcon, RetryIcon, WarningTriangleIcon } from "@/components/ui/icons/lucideIcons";
import { Button } from "@/components/ui/Button/Button";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import { vocabulary } from "@/types/generated/vocabulary";
import { cn } from "@/lib/cn";
import { useTranslations } from "next-intl";
import { textVariants, typeRole } from "@/components/ui/Text/Text";
import type { FetchFailure } from "@/types/fetchFailure";

// 警告の出所をまたいで共有するバッジ。段階は出所をまたいで共通で、呼び名は出所ごと。
type WarningBadgeLevel = NonNullable<components["schemas"]["ActiveWarning"]["level"]>;

// バッジの出所。同じ段階でも出所ごとに呼び名が違う（backendの宣言が持つ）。
type WarningBadgeSource = keyof typeof vocabulary.warningBadge;

export interface WarningBadgeItem {
  id: string;
  label: string;
  level: WarningBadgeLevel;
  source: WarningBadgeSource;
  /** 補足（付随事項・値・状況の文等）。詳細パネルへ本文として出す。 */
  title?: string;
}

interface WarningBadgeListProps {
  items: WarningBadgeItem[];
  failures: readonly FetchFailure[];
}

// 段階の並び（軽い→重い）と、出所ごとの呼び名・色は、生成物の語彙から引く。
const LEVEL_ORDER: readonly WarningBadgeLevel[] = vocabulary.warningBadge.jma.map((entry) => entry.level);

function levelDisplay(item: WarningBadgeItem): { label: string; color: string } {
  return vocabulary.warningBadge[item.source].find((entry) => entry.level === item.level)!;
}

const DETAIL_PANEL_PROPS = {
  layer: "header",
  className: "max-h-[60vh] max-w-[min(90vw,20rem)] overflow-y-auto",
  side: "bottom",
  align: "end",
} as const;

// 最も警戒度が高いitem（同じなら先の方）。呼び名は出所で変わるため、段階ではなくitemを返す。
function highestLevelItem(items: readonly WarningBadgeItem[]): WarningBadgeItem {
  return items.reduce<WarningBadgeItem>(
    (highest, item) => (LEVEL_ORDER.indexOf(item.level) > LEVEL_ORDER.indexOf(highest.level) ? item : highest),
    items[0]!,
  );
}

// 最も警戒度が高い段階の呼び名と件数を、その段階の色のアイコンを添えて常時出し、全件はタップで開く詳細に出す
// （警報の存在に気づけないことを避けつつ、ヘッダーの幅に収める）。
export default function WarningBadgeList({ items, failures }: WarningBadgeListProps) {
  return (
    <>
      {items.length > 0 && <WarningSummary items={items} />}
      {failures.length > 0 && <WarningFetchFailureMark failures={failures} />}
    </>
  );
}

// 取得に失敗している間だけ出す印。バッジが0件のときに「警告なし」と読ませず、取れていないデータを当てにした
// 画面（地図・生成）を正常と読ませないためのもので、成功している間は何も出さない。常時は短い文字の印だけにし、
// 何が取れていないか・何が起きているか・再試行はタップで開く。
function WarningFetchFailureMark({ failures }: { failures: readonly FetchFailure[] }) {
  const t = useTranslations();
  const labels = failures.map((failure) => failure.label).join(t("common.listSeparator"));
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          aria-label={t("conditions.warning.notFetchedLabel", { mark: t("conditions.warning.notFetchedMark"), labels })}
          usage={t("conditions.warning.notFetchedUsage")}
        >
          <NotFetchedIcon size={18} />
          {t("conditions.warning.notFetchedMark")}
        </Button>
      </PopoverTrigger>
      <PopoverContent {...DETAIL_PANEL_PROPS}>
        <p className={cn(textVariants({ variant: "heading" }), typeRole.body, "mb-1")}>
          {t("conditions.warning.notFetched", { labels })}
        </p>
        <ul className="mt-1 mb-0 flex flex-col gap-1 pl-4">
          {failures.map((failure) => (
            <li key={failure.id} className={cn(textVariants({ variant: "hint" }), "leading-[1.4]")}>
              <span className="block">{failure.detail ? `${failure.label}: ${failure.detail}` : failure.label}</span>
              <span className="block">
                <GuideText text={failure.effect} />
              </span>
              {failure.onRetry && (
                <Button
                  variant="warning"
                  className="mt-0.5"
                  onClick={failure.onRetry}
                  usage={t("conditions.warning.retryUsage")}
                >
                  <RetryIcon />
                  {t("conditions.warning.retry")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

function WarningSummary({ items }: { items: WarningBadgeItem[] }) {
  const t = useTranslations("conditions.warning");
  const top = levelDisplay(highestLevelItem(items));
  const summaryLabel = items.length > 1 ? t("count", { label: top.label, count: String(items.length) }) : top.label;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" aria-label={t("summaryLabel", { summary: summaryLabel })} usage={t("summaryUsage")}>
          {/* 段階の色はアイコンだけに付ける（明るい段階の色の文字は地の上で読めない）。 */}
          <span className="inline-flex" style={{ color: top.color }}>
            <WarningTriangleIcon size={18} />
          </span>
          {summaryLabel}
        </Button>
      </PopoverTrigger>
      <PopoverContent {...DETAIL_PANEL_PROPS}>
        <div role="list" aria-label={t("details")} className="flex flex-col gap-2">
          {items.map((item) => (
            <div key={item.id} role="listitem" className="flex flex-col gap-1">
              <span
                className={cn(
                  typeRole.body,
                  "inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-0.5 font-bold text-white",
                )}
                style={{ backgroundColor: levelDisplay(item).color }}
              >
                {item.label}
              </span>
              {item.title && <p className={cn(textVariants({ variant: "hint" }), "leading-[1.4]")}>{item.title}</p>}
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
