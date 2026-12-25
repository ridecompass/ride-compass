"use client";

import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { useDebugEnabled, useDebugLogEntries } from "@/hooks/useDebugLog";
import { CopyIcon } from "@/components/ui/icons/lucideIcons";
import { clearDebugLog, type DebugLogEntry, type DebugLogLevel } from "@/lib/debugLog";
import FloatingPanel from "@/components/FloatingPanel/FloatingPanel";
import { Button } from "@/components/ui/Button/Button";
import { Callout, calloutVariants } from "@/components/ui/Callout/Callout";
import { Select } from "@/components/ui/Input/Input";
import { LogLine } from "@/components/ui/LogLine/LogLine";
import { textVariants } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";

interface DebugConsoleProps {
  /** パネルの開閉（デバッグモードのON/OFFとは別。記録はモードがONなら常に続く）。 */
  open: boolean;
  onClose: () => void;
}

// 「この段階以上だけ出す」の下限で絞る。
const LEVEL_ORDER: readonly DebugLogLevel[] = ["info", "warn", "error"];

/** 1行の末尾に添える詳細。無ければnull。 */
function detailText(entry: DebugLogEntry): string | null {
  return entry.detail == null ? null : JSON.stringify(entry.detail);
}

function entryText(entry: DebugLogEntry): string {
  const detail = detailText(entry);
  return `${entry.time} [${entry.category}] ${entry.message}${detail === null ? "" : ` ${detail}`}`;
}

/** デバッグモードのときだけ地図の上に浮かべる、地図の出来事とAPI呼び出しのログ。 */
export default function DebugConsole({ open, onClose }: DebugConsoleProps) {
  const t = useTranslations("common.debugConsole");
  const enabled = useDebugEnabled();
  const entries = useDebugLogEntries();
  const listRef = useRef<HTMLDivElement>(null);
  const [minLevel, setMinLevel] = useState<DebugLogLevel>("info");
  const { copied, error: copyError, copy } = useCopyToClipboard();

  const visibleEntries = useMemo(
    () => entries.filter((entry) => LEVEL_ORDER.indexOf(entry.level) >= LEVEL_ORDER.indexOf(minLevel)),
    [entries, minLevel],
  );

  // 開き直したときも送る（一覧は閉じている間は描かないので、開くと先頭から描かれる）。
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [visibleEntries, enabled, open]);

  // 閉じている間は行を組まない（記録のたびに全行の詳細を文字にし直すことになる）。
  if (!enabled || !open) return null;

  return (
    <FloatingPanel
      open={open}
      onClose={onClose}
      title={t("title")}
      topRem={4.25}
      widthRem={22}
      maxHeightPx={420}
      headerButtons={
        <>
          <Select
            value={minLevel}
            onChange={(e) => setMinLevel(e.target.value as DebugLogLevel)}
            className="text-caption min-h-7 px-1 py-0.5"
            aria-label={t("level")}
            data-usage={t("levelUsage")}
          >
            {LEVEL_ORDER.map((level) => (
              <option key={level} value={level}>
                {t(`levels.${level}`)}
              </option>
            ))}
          </Select>
          <Button
            size="iconSm"
            usage={t("copyUsage")}
            // コピーするのは絞り込んで画面に出ている行だけ（絞って見つけた数行を渡せるように）。
            onClick={() => copy(visibleEntries.map(entryText).join("\n"))}
            disabled={visibleEntries.length === 0}
            aria-label={t("copy", { copied: String(copied) })}
          >
            <CopyIcon />
          </Button>
          <Button size="xs" usage={t("clearUsage")} onClick={clearDebugLog}>
            {t("clear")}
          </Button>
        </>
      }
    >
      {/* ログの行は知らせなので、窓の面と分けて知らせの面に並べる。 */}
      {copyError !== null && (
        <Callout tone="danger" className="text-caption rounded-none px-2 py-1">
          {copyError}
        </Callout>
      )}
      <div
        ref={listRef}
        className={cn(
          calloutVariants({ tone: "info" }),
          "min-h-0 flex-1 overflow-y-auto rounded-none rounded-b-md px-2 py-1 wrap-anywhere",
        )}
      >
        {entries.length === 0 && <p className={textVariants({ variant: "hint" })}>{t("waiting")}</p>}
        {entries.length > 0 && visibleEntries.length === 0 && (
          <p className={textVariants({ variant: "hint" })}>
            {t("noMatch", { all: t("levels.info"), total: String(entries.length) })}
          </p>
        )}
        {visibleEntries.map((entry) => {
          const detail = detailText(entry);
          return (
            <LogLine
              key={entry.id}
              tone={entry.level === "error" ? "error" : entry.level === "warn" ? "warning" : "normal"}
              data-level={entry.level}
            >
              <span className="text-muted">{entry.time}</span>{" "}
              <span className="text-accent-text">[{entry.category}]</span> <span>{entry.message}</span>
              {detail !== null && <span className="text-muted"> {detail}</span>}
            </LogLine>
          );
        })}
      </div>
    </FloatingPanel>
  );
}
