"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import BottomSheet, { SheetOpenContent, type SheetLevel } from "@/components/BottomSheet/BottomSheet";

import ErrorText from "@/features/route/ErrorText/ErrorText";
import { NewRouteIcon, RouteDiffIcon, RouteSpliceIcon, UndoAllIcon, UndoIcon } from "@/components/ui/icons/icons";
import { formatDelta, metricDifferences } from "@/features/route/routeEditDiff";
import { formatMetric } from "@/features/route/routeFigures";
import SpliceDeltaBar, { type AxisDelta } from "@/features/route/RouteSplicePanel/SpliceDeltaBar";
import SpliceMetricGrid from "@/features/route/RouteSplicePanel/SpliceMetricGrid";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { MINUTE_UNIT, secondsToMinutes } from "@/lib/duration";
import { costAxisColor, costAxisLabel, type PenaltyCatalog } from "@/lib/routePenalty";
import type { RouteCandidate } from "@/types/route";
import { Button, EDGE_START } from "@/components/ui/Button/Button";
import { ForwardMark, PreviousMark } from "@/components/ui/icons/marks";
import { phrased } from "@/components/ui/GuideText/GuideText";
import { textVariants } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";
import { cardVariants } from "@/components/ui/Card/Card";

interface RouteSplicePanelProps {
  /** 編集の元。1本に固定で、地図で他候補を押しても変わらない。 */
  displayed: RouteCandidate;
  /** 適用済みの入れ替えの数。 */
  appliedCount: number;
  /** 次に選べる入れ替えがあるか（無ければ「他の候補と別の道を通る区間がありません」）。 */
  hasAlternatives: boolean;
  /** 地図で選んでいる入れ替え先の位置（0から）。選んでいなければnull。 */
  focusedIndex: number | null;
  /** 選べる入れ替え先の数。 */
  swapCount: number;
  /** 入れ替え先を位置（0から）で選ぶ。 */
  onFocus: (index: number) => void;
  /** 選んでいる入れ替え先へ入れ替える。 */
  onSwap: () => void;
  /** 直前の1手を戻す。 */
  onUndo: () => void;
  /** 入れ替えをすべて取り消して元のルートへ戻す。 */
  onReset: () => void;
  /** 「評価する」で評価した、いまの組み合わせの候補。まだ見ていなければnull。 */
  preview: RouteCandidate | null;
  /** 評価した組み合わせと同じ道を通る、一覧の候補のid。無ければnull（あれば決める操作は、新しく足さずにこの候補を選ぶ切り替えになる）。 */
  sameRouteId: string | null;
  /** そのルートを指す一覧の名前（元の候補と同じ道の候補の名前を引く）。 */
  nameOf: (routeId: string) => string;
  /** 差分の評価を待っている間はtrue。 */
  previewing: boolean;
  /** いまの組み合わせを評価して結果を出す。 */
  onPreview: () => void;
  onApply: () => void;
  /** 組み合わせた経路の評価を待っている間はtrue。 */
  applying: boolean;
  /** 組み合わせに失敗した理由。押した場所から見えないと「押しても何も起きない」になる。 */
  error: string | null;
  /** 編集をやめて候補の一覧へ戻る。 */
  onCancel: () => void;
  /** 費用の軸の一覧（差分バーのラベルと色の正本）。 */
  catalog: PenaltyCatalog;
}

/** 負荷の差（分）がこれ未満の軸は差分バーへ出さない（1pxの破片が並ぶと読めない）。 */
const MIN_PENALTY_DELTA_MINUTES = 0.1;
/** 差分バーの下へ数値を書く軸の数。大きい順。 */
const LABELLED_DELTA_COUNT = 2;

/** 元→編集後で負荷（分）が動いた軸（大きい順）。減った軸は負、増えた軸は正。片側にしか無い軸は、無い側を0と数える。 */
function penaltyDeltas(base: RouteCandidate, after: RouteCandidate, catalog: PenaltyCatalog): AxisDelta[] {
  const seconds = (route: RouteCandidate, axisId: string) => route.penalty.axis_seconds[axisId] ?? 0;
  const axisIds = new Set([...Object.keys(base.penalty.axis_seconds), ...Object.keys(after.penalty.axis_seconds)]);
  return [...axisIds]
    .map((axisId) => ({
      axisId,
      label: costAxisLabel(catalog, axisId),
      color: costAxisColor(catalog, axisId),
      delta: secondsToMinutes(seconds(after, axisId) - seconds(base, axisId)),
    }))
    .filter((item) => Math.abs(item.delta) >= MIN_PENALTY_DELTA_MINUTES)
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
}

/** `edge_ids`が空の候補では区間を出せない。 */
const unavailableFor = (displayed: RouteCandidate) => displayed.edge_ids.length === 0;

const HEADING_ID = "splice-heading";

/**
 * 区間の入れ替えの画面の上の帯: 左に「キャンセル」、真ん中に題と(i)、右に「1つ前に戻す」「すべて元に戻す」。その下に、入れ替えられない
 * ときはその理由と、入れ替えた回数（押し方は(i)が言う）。スマホはページの上の帯に替えて出し、PC は編集面の頭に置く。
 */
function SpliceScreenBar({
  displayed,
  appliedCount,
  hasAlternatives,
  onCancel,
  onUndo,
  onReset,
  headingLevel: Heading,
}: Pick<RouteSplicePanelProps, "displayed" | "appliedCount" | "hasAlternatives" | "onCancel" | "onUndo" | "onReset"> & {
  /** 題の見出しの段（スマホはページの頭の見出し、PC はパネルの区分の中の見出し）。 */
  headingLevel: "h2" | "h3";
}) {
  const t = useTranslations("route.splice");
  const hint = unavailableFor(displayed) ? "unavailable" : hasAlternatives ? "choosing" : "no-alternatives";
  const notice = hint === "unavailable" ? t("unavailable") : hint === "no-alternatives" ? t("noAlternatives") : null;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center">
        <div className="flex flex-auto">
          {/* 戻る印（‹）は戻る道にだけ使う。やめると入れ替えを捨てるので、印を付けない。 */}
          <Button variant="text" size="sm" className={EDGE_START} usage={t("cancelUsage")} onClick={onCancel}>
            {t("cancel")}
          </Button>
        </div>
        <div className="flex shrink-0 items-center">
          <Heading className={cn(textVariants({ variant: "heading" }), "whitespace-nowrap")} id={HEADING_ID}>
            {t("heading")}
          </Heading>
          {/* 押し方は画面に書かず、読み上げにだけ文で置く（設計原則「冗長なものは削る」）。 */}
          <span className="sr-only">{t("guide", { swap: t("swap") })}</span>
        </div>
        {/* 入れ替える前も押せないまま置き、入れ替えるたびに帯の並びが動かないようにする。 */}
        <div className="flex flex-auto justify-end">
          <Button
            variant="ghost"
            size="stacked"
            className={STACKED_TIGHT}
            onClick={onUndo}
            disabled={appliedCount === 0}
            usage={t("undoUsage")}
          >
            <UndoIcon />
            <StackedLabel text={t("undo")} />
          </Button>
          <Button
            variant="ghost"
            size="stacked"
            className={STACKED_TIGHT}
            onClick={onReset}
            disabled={appliedCount === 0}
            usage={t("resetUsage")}
          >
            <UndoAllIcon />
            <StackedLabel text={t("reset")} />
          </Button>
        </div>
      </div>
      {(notice !== null || appliedCount > 0) && (
        <p className={textVariants({ variant: "hint" })} data-state={hint}>
          {notice !== null && <span className="block">{notice}</span>}
          {appliedCount > 0 && <span className="block">{t("applied", { count: String(appliedCount) })}</span>}
        </p>
      )}
    </div>
  );
}

/**
 * 帯の脇の戻す2つの横の余白。帯の群の間の空きも持たず、ボタンの内の余白だけで隔てて、スマホの幅 320 でも
 * 「キャンセル」・題・戻す2つを1行に収める。
 */
const STACKED_TIGHT = "px-0.5";

/** 帯の脇のボタンの名前。帯が狭いときは言葉のまとまりの間でだけ折り、字の間では折らない（Safari は字の間で折るため）。 */
function StackedLabel({ text }: { text: string }) {
  return <span className="whitespace-normal break-keep">{phrased(text)}</span>;
}

/**
 * 入れ替えの決める段: 同じ道の候補の知らせ・失敗の理由と、入れ替えの段（入れ替え先があるとき）と、同じ幅の2列の「評価する」
 * 「この形で決める」。区間を出せない候補では何も出さない。主役は、入れ替え先を選んでいる間は「この道に入れ替える」。
 * `mobile`（スマホの専用の画面）のときは、評価のあとに頭へ結果の1行（入れ替えたあとの時間と距離と元との差）を足し、選んでいる入れ替え先が
 * 無ければ「この形で決める」を主役にする。PC は同じ値を詳しい比べの表が並べて出す。
 */
function SpliceDecision({
  displayed,
  appliedCount,
  preview,
  sameRouteId,
  nameOf,
  onPreview,
  previewing,
  onApply,
  applying,
  error,
  focusedIndex,
  swapCount,
  onFocus,
  onSwap,
  mobile = false,
}: Pick<
  RouteSplicePanelProps,
  | "displayed"
  | "focusedIndex"
  | "swapCount"
  | "onFocus"
  | "onSwap"
  | "appliedCount"
  | "preview"
  | "sameRouteId"
  | "nameOf"
  | "onPreview"
  | "previewing"
  | "onApply"
  | "applying"
  | "error"
> & { mobile?: boolean }) {
  const t = useTranslations("route.splice");
  if (unavailableFor(displayed)) return null;
  const sameRouteName = sameRouteId === null ? null : nameOf(sameRouteId);
  const focusedSwap = focusedIndex !== null;
  return (
    <div className="flex flex-col gap-1.5">
      {mobile && preview && <SpliceSummary displayed={displayed} preview={preview} />}
      {sameRouteName !== null && (
        <p className={textVariants({ variant: "hint" })}>{t("sameRoute", { name: sameRouteName })}</p>
      )}
      {error && <ErrorText>{error}</ErrorText>}
      {swapCount > 0 && <SwapRow focusedIndex={focusedIndex} count={swapCount} onFocus={onFocus} onSwap={onSwap} />}
      <div className="grid grid-cols-2 gap-2">
        <Button onClick={onPreview} disabled={appliedCount === 0} aria-busy={previewing} usage={t("previewUsage")}>
          <RouteDiffIcon />
          {t("preview")}
        </Button>
        {/* 同じ道なら押しても新しく足さずにその候補を選ぶので、決める操作をその候補への切り替えに替える。 */}
        {sameRouteName === null ? (
          <Button
            variant={mobile && !focusedSwap ? "primary" : undefined}
            onClick={onApply}
            disabled={appliedCount === 0}
            aria-busy={applying}
            usage={t("applyUsage")}
          >
            <NewRouteIcon />
            {t("apply")}
          </Button>
        ) : (
          <Button onClick={onApply} aria-busy={applying} usage={t("switchToSameUsage")}>
            {t("switchToSame", { name: sameRouteName })}
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * 入れ替えの段: 主ボタン「この道に入れ替える」と、その両脇の入れ替え先の送り（‹ ›）。番号はボタンの中に添える。送ると選びが移り、
 * 地図がその組へ寄る。入れ替え先が1つなら送りを出さない。
 */
function SwapRow({
  focusedIndex,
  count,
  onFocus,
  onSwap,
}: {
  focusedIndex: number | null;
  count: number;
  onFocus: (index: number) => void;
  onSwap: () => void;
}) {
  const t = useTranslations("route.splice");
  const index = focusedIndex ?? 0;
  const position = { index: String(index + 1), count: String(count) };
  return (
    <div className="flex items-center gap-1">
      {count > 1 && (
        <Button
          variant="stepper"
          onClick={() => onFocus(index - 1)}
          disabled={index <= 0}
          aria-label={t("previousSwap")}
          title={t("previousSwap")}
          usage={t("previousSwapUsage")}
        >
          <PreviousMark />
        </Button>
      )}
      <Button
        variant="primary"
        className="flex-1"
        onClick={onSwap}
        disabled={focusedIndex === null}
        usage={t("swapUsage")}
      >
        <RouteSpliceIcon />
        {t("swap")}
        {count > 1 && (
          <span className="tabular-nums opacity-80" aria-hidden="true">
            {t("swapPosition", position)}
          </span>
        )}
      </Button>
      {count > 1 && <span className="sr-only">{t("swapPositionLabel", position)}</span>}
      {count > 1 && (
        <Button
          variant="stepper"
          onClick={() => onFocus(index + 1)}
          disabled={index >= count - 1}
          aria-label={t("nextSwap")}
          title={t("nextSwap")}
          usage={t("nextSwapUsage")}
        >
          <ForwardMark />
        </Button>
      )}
    </div>
  );
}

/** 評価の結果の1行（スマホの板の閉じた段は詳しい比べの表を隠すので、入れ替えたあとの所要時間と距離をここで読ませる）。 */
function SpliceSummary({ displayed, preview }: { displayed: RouteCandidate; preview: RouteCandidate }) {
  const t = useTranslations("route.splice");
  const metrics = metricDifferences(displayed, preview);
  const [duration, distance] = (["duration", "distance"] as const).map((figure) =>
    metrics.find((metric) => metric.figure === figure)!,
  );
  const figures = [duration, distance]
    .flatMap((metric) => (metric.after === null ? [] : [formatMetric(metric, metric.after)]))
    .join(" ");
  return (
    <p className={textVariants({ variant: "hint" })} data-state="evaluated">
      {t("summaryAfter", { figures })}
      {duration.delta !== null && (
        <span>{t("summaryDelta", { delta: `${formatDelta(duration.delta, duration.digits)}${duration.unit}` })}</span>
      )}
    </p>
  );
}

/**
 * 入れ替えの詳しい比べ: 距離・時間・負荷の表（元 → 入れ替え後、差）と要因ごとの差の棒と、棒の下に大きい要因の差。
 * スマホの板では引き上げた段にだけ出す。区間を出せない候補では何も出さない。
 */
function SpliceComparison({
  displayed,
  preview,
  catalog,
}: Pick<RouteSplicePanelProps, "displayed" | "preview" | "catalog">) {
  const t = useTranslations("route.splice");
  if (unavailableFor(displayed)) return null;
  const deltas = preview ? penaltyDeltas(displayed, preview, catalog) : [];
  return (
    <div className="flex flex-col gap-1.5">
      <SpliceMetricGrid displayed={displayed} preview={preview} />
      {/* 軸別は元・編集後の2本を並べず、差だけの1本にする。中央が0で、左が楽になった側。棒は色だけなので、大きい軸は名前と値を下に書く。 */}
      {deltas.length > 0 && (
        <>
          <SpliceDeltaBar deltas={deltas} />
          <p className={textVariants({ variant: "hint" })} data-state="deltas">
            {deltas.slice(0, LABELLED_DELTA_COUNT).map((item) => (
              <span className="mr-2.5" key={item.axisId}>
                {item.label} {formatDelta(item.delta, 1)}
                {MINUTE_UNIT}
              </span>
            ))}
          </p>
        </>
      )}
      {/* 評価済みで棒が空なのは、どの軸の差も棒に出す下限に届かないとき。 */}
      {preview && deltas.length === 0 && (
        <p className={textVariants({ variant: "hint" })} data-state="unchanged">
          {t("noChange")}
        </p>
      )}
    </div>
  );
}

/** PC の「ルートの候補」の区分に出す、区間の入れ替えの編集面（上の帯・決める段・詳しい比べを1つの面に積む）。 */
export default function RouteSplicePanel(props: RouteSplicePanelProps) {
  return (
    <section
      className={cn(cardVariants({ variant: "outline" }), "flex flex-col gap-1.5 rounded-lg bg-surface-2")}
      aria-labelledby={HEADING_ID}
    >
      <SpliceScreenBar {...props} headingLevel="h3" />
      <SpliceDecision {...props} />
      <SpliceComparison {...props} />
    </section>
  );
}

/**
 * スマホの区間の入れ替えの画面の上の帯。ページの上の帯に替えて出し、下の板（`MobileSpliceSheet`）と対で専用の画面にする。
 */
export function MobileSpliceBar(props: Omit<RouteSplicePanelProps, "nameOf" | "catalog">) {
  return (
    <header className="flex-shrink-0 border-b border-border bg-surface px-3 py-1">
      <SpliceScreenBar {...props} headingLevel="h2" />
    </header>
  );
}

/**
 * スマホの区間の入れ替えの画面の下の板。地図を広く残すため閉じた段で始め、閉じた段は決める段（入れ替えの段と「評価する」「この形で決める」、評価のあとは結果の1行）だけにし、
 * 距離・時間・負荷の表と要因ごとの差の棒は開いた段にだけ出す。段は候補の板と分けて持ち、開くたびに閉じた段から始める。
 */
export function MobileSpliceSheet(props: Omit<RouteSplicePanelProps, "catalog">) {
  const t = useTranslations("route.splice");
  const catalog = useCostAxisCatalog();
  const [level, setLevel] = useState<SheetLevel>("closed");
  return (
    <BottomSheet
      level={level}
      onLevelChange={setLevel}
      title={t("heading")}
      header={<SpliceDecision {...props} mobile />}
    >
      <SheetOpenContent>
        <SpliceComparison {...props} catalog={catalog} />
      </SheetOpenContent>
    </BottomSheet>
  );
}
