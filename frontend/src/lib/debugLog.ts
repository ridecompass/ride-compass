// 調査用デバッグモード。マップ表示イベント・外部API呼び出しをイベント単位でログする。
// フレームワーク非依存のシングルトンとして持つことで、Reactコンポーネントだけでなく
// services/配下のfetchラッパーや地図のイベントハンドラからも直接呼べるようにする。

import { translate } from "@/i18n/config";
import { createLiveValue } from "@/lib/liveValue";
import { readStored, writeStored } from "@/lib/safeStorage";

export type DebugLogLevel = "info" | "warn" | "error";

export interface DebugLogEntry {
  id: number;
  time: string;
  category: string;
  message: string;
  detail?: unknown;
  level: DebugLogLevel;
}

const STORAGE_KEY = "ridecompass:debug-enabled";
const MAX_ENTRIES = 300;

const LABEL = translate("common.stored.debugConsoleShown");
// 端末の保存値は、初めて要るときに読む（サーバー側の描画では読めない）。読むのは描く間なので、読んだ値は知らせずに置き、
// 知らせるのは切り替えたときだけにする。
let stored: boolean | undefined;
const switched = createLiveValue<boolean | undefined>(undefined);
const entries = createLiveValue<DebugLogEntry[]>([]);
let nextId = 1;

export function isDebugEnabled(): boolean {
  return switched.current() ?? (stored ??= readStored<boolean>(STORAGE_KEY, LABEL) ?? false);
}

export function setDebugEnabled(next: boolean): void {
  writeStored(STORAGE_KEY, LABEL, next);
  switched.set(next);
}

export const getDebugLogEntries = entries.current;

export function clearDebugLog(): void {
  entries.set([]);
}

export function subscribeDebugLog(listener: () => void): () => void {
  const unsubscribes = [switched.subscribe(listener), entries.subscribe(listener)];
  return () => unsubscribes.forEach((unsubscribe) => unsubscribe());
}

function formatTime(date: Date): string {
  return `${date.toTimeString().slice(0, 8)}.${String(date.getMilliseconds()).padStart(3, "0")}`;
}

export function debugLog(category: string, message: string, detail?: unknown, level: DebugLogLevel = "info"): void {
  if (!isDebugEnabled()) return;
  const entry: DebugLogEntry = { id: nextId++, time: formatTime(new Date()), category, message, detail, level };
  const next = entries.current().slice(1 - MAX_ENTRIES);
  next.push(entry);
  const consoleFn = level === "error" ? console.error : level === "warn" ? console.warn : console.debug;
  consoleFn(`[RideCompass Debug] [${category}] ${message}`, detail ?? "");
  entries.set(next);
}
