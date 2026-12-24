"use client";

import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { Callout } from "@/components/ui/Callout/Callout";
import { CopyIcon } from "@/components/ui/icons/lucideIcons";
import { Card } from "@/components/ui/Card/Card";
import { Input, Select } from "@/components/ui/Input/Input";
import { Button } from "@/components/ui/Button/Button";
import { getRecentLogs, type LogLevelName } from "@/features/admin/adminApi";
import { vocabulary } from "@/types/generated/vocabulary";
import { LogLine } from "@/components/ui/LogLine/LogLine";
import { textVariants } from "@/components/ui/Text/Text";
import { errorMessage } from "@/lib/apiError";
import { getQueryClient } from "@/lib/queryClient";

const DEFAULT_LIMIT = 200;
/** 選べるレベル（軽い順）。**backendの宣言の並びそのもの**（生成物`vocabulary.ts: logLevels`）。キーの過不足は
 * backendの契約から引いた型が検査する。 */
const LOG_LEVEL_OPTIONS: readonly LogLevelName[] = vocabulary.logLevels;

// フロントのDebugConsole（lib/debugLog.ts、entry.level="info"/"warn"/"error"）と同じ
// 「レベルで色分けする」見た目に揃える。backendの整形済みログ行（request_log.py:
// LOG_FORMAT）は先頭付近に"[LEVELNAME]"を含むため、そこから正規表現で取り出す。
const LEVEL_PATTERN = new RegExp(`\\[(${LOG_LEVEL_OPTIONS.join("|")})\\]`);

function logTone(level: LogLevelName | null): "error" | "warning" | "normal" {
  if (level === "ERROR" || level === "CRITICAL") return "error";
  return level === "WARNING" ? "warning" : "normal";
}

function parseLogLevel(line: string): LogLevelName | null {
  const match = line.match(LEVEL_PATTERN);
  return (match?.[1] as LogLevelName | undefined) ?? null;
}

// 「開発者」タブからbackendの直近ログ（GET /api/admin/debug/logs）を見られるパネル。
// /adminページ自体が既にブラウザ標準のBasic認証で保護されているため、認証情報の入力欄は持たない。
// 取得は開いたとき自動ではなく「取得」ボタン押下時のみ（SystemStatusPanelと同じ、
// プロセス内スナップショットのためポーリング不要）。
export default function BackendLogsPanel() {
  const t = useTranslations("admin.logs");
  const tDeveloper = useTranslations("admin.developer");
  const [contains, setContains] = useState("");
  const [minLevel, setMinLevel] = useState<LogLevelName | "">("WARNING");
  const [limit, setLimit] = useState(String(DEFAULT_LIMIT));
  const [lines, setLines] = useState<string[] | null>(null);
  const fetchLogs = useMutation({ mutationFn: getRecentLogs, onSuccess: setLines }, getQueryClient());
  const error = fetchLogs.isError ? errorMessage(fetchLogs.error) : null;
  // 絞り込みの欄は1文字ごとに描き直すので、行の段階は取得したときに1回だけ読む。
  const levels = useMemo(() => lines?.map(parseLogLevel) ?? [], [lines]);
  const { copied, error: copyError, copy } = useCopyToClipboard();

  const handleFetch = () => {
    fetchLogs.mutate({
      contains: contains.trim() || undefined,
      min_level: minLevel || undefined,
      limit: Number(limit),
    });
  };

  return (
    <Card className="flex flex-col gap-2">
      <div className={textVariants({ variant: "heading" })}>{t("title")}</div>
      <p className={textVariants({ variant: "hint" })}>{t("hint", { debugLog: tDeveloper("debugLog") })}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={minLevel}
          onChange={(e) => setMinLevel(e.target.value as LogLevelName | "")}
          aria-label={t("minLevel")}
        >
          <option value="">{t("allLevels")}</option>
          {LOG_LEVEL_OPTIONS.map((level) => (
            <option key={level} value={level}>
              {t("levelOrAbove", { level })}
            </option>
          ))}
        </Select>
        <Input
          type="text"
          placeholder={t("contains")}
          value={contains}
          onChange={(e) => setContains(e.target.value)}
          className="min-w-48 flex-1"
        />
        <Input
          type="number"
          value={limit}
          onChange={(e) => setLimit(e.target.value)}
          className="w-24"
          aria-label={t("limit")}
        />
        <Button usage={null} onClick={handleFetch}>
          {fetchLogs.isPending ? t("fetching") : t("fetch")}
        </Button>
      </div>
      {error && <Callout tone="danger">{t("failed", { message: error })}</Callout>}
      {lines && lines.length === 0 && !error && <p className={textVariants({ variant: "hint" })}>{t("empty")}</p>}
      {lines && lines.length > 0 && (
        <>
          {/* 行ごとのdivを1件ずつドラッグ選択するのは手間なため、表示中の全行を
              まとめてクリップボードへコピーするボタンを用意する。 */}
          <div className="flex justify-end">
            <Button usage={null} variant="secondary" onClick={() => copy(lines.join("\n"))}>
              <CopyIcon />
              {copied ? t("copied") : t("copy")}
            </Button>
          </div>
          {/* ログ取得の失敗（error）とは原因も対処も別なので、同じ行へ混ぜない。 */}
          {copyError && <Callout tone="danger">{copyError}</Callout>}
          <div className="max-h-96 overflow-auto p-2 rounded-sm border border-border bg-surface">
            {lines.map((line, i) => (
              <LogLine key={i} tone={logTone(levels[i])} data-level={levels[i]}>
                {line}
              </LogLine>
            ))}
          </div>
        </>
      )}
    </Card>
  );
}
