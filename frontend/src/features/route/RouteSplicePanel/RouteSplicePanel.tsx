"use client";

import { useTranslations } from "next-intl";

import ErrorText from "@/features/route/ErrorText/ErrorText";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import { NewRouteIcon, RouteDiffIcon, UndoAllIcon, UndoIcon } from "@/components/ui/icons/icons";
import { formatDelta } from "@/features/route/routeEditDiff";
import SpliceDeltaBar, { type AxisDelta } from "@/features/route/RouteSplicePanel/SpliceDeltaBar";
import SpliceMetricGrid from "@/features/route/RouteSplicePanel/SpliceMetricGrid";
import { MINUTE_UNIT, secondsToMinutes } from "@/lib/duration";
import { costAxisColor, costAxisLabel, type PenaltyCatalog } from "@/lib/routePenalty";
import type { RouteCandidate } from "@/types/route";
import { Button, EDGE_START } from "@/components/ui/Button/Button";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import { SplitRow } from "@/components/ui/SplitRow/SplitRow";
import { textVariants } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";
import { cardVariants } from "@/components/ui/Card/Card";

export interface RouteSplicePanelProps {
  /** 編集の元。1本に固定で、地図で他候補を押しても変わらない。 */
  displayed: RouteCandidate;
  /** 適用済みの入れ替えの数。 */
  appliedCount: number;
  /** 次に選べる入れ替えがあるか（無ければ「他の候補と別の道を通る区間がありません」）。 */
  hasAlternatives: boolean;
  /** 直前の1手を戻す。 */
  onUndo: () => void;
  /** 入れ替えをすべて取り消して元のルートへ戻す。 */
  onReset: () => void;
  /** 「評価する」で評価した、いまの組み合わせの候補。まだ見ていなければnull。 */
  preview: RouteCandidate | null;
  /** 評価した組み合わせと同じ道を通る、一覧の候補の名前。無ければnull（あれば決める操作は、新しく足さずにこの候補を選ぶ切り替えになる）。 */
  sameRouteName: string | null;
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
 * 区間の入れ替えの画面の上の帯: 「やめる」・題・(i)・入れ替えた回数と、その下の押し方の一言（入れ替えられないときはその理由）。
 * スマホはページの上の帯に替えて出し、PC は編集面の頭に置く。
 */
export function SpliceScreenBar({
  displayed,
  appliedCount,
  hasAlternatives,
  onCancel,
  headingLevel: Heading,
}: Pick<RouteSplicePanelProps, "displayed" | "appliedCount" | "hasAlternatives" | "onCancel"> & {
  /** 題の見出しの段（スマホはページの頭の見出し、PC はパネルの区分の中の見出し）。 */
  headingLevel: "h2" | "h3";
}) {
  const t = useTranslations("route.splice");
  const hint = unavailableFor(displayed) ? "unavailable" : hasAlternatives ? "choosing" : "no-alternatives";
  return (
    <div className="flex flex-col gap-1">
      <SplitRow
        start={
          <>
            {/* 戻る印（‹）は戻る道にだけ使う。やめると入れ替えを捨てるので、印を付けない。 */}
            <Button variant="text" size="sm" className={EDGE_START} usage={t("cancelUsage")} onClick={onCancel}>
              {t("cancel")}
            </Button>
            <Heading className={cn(textVariants({ variant: "heading" }), "whitespace-nowrap")} id={HEADING_ID}>
              {t("heading")}
            </Heading>
            {/* 使い方は画面へ書かずここへ置く（設計原則「冗長なものは削る」）。 */}
            <InfoPopover triggerAriaLabel={t("info")} triggerClassName="-mx-1">
              <GuideText text={t("guide")} />
            </InfoPopover>
            {appliedCount > 0 && (
              <span className={cn(textVariants({ variant: "hint" }), "ml-1 whitespace-nowrap")}>
                {t("applied", { count: String(appliedCount) })}
              </span>
            )}
          </>
        }
      />
      <p className={textVariants({ variant: "hint" })} data-state={hint}>
        {t(hint === "unavailable" ? "unavailable" : hint === "choosing" ? "tapHint" : "noAlternatives")}
      </p>
    </div>
  );
}

/**
 * 入れ替えの操作の行: 1つ前に戻す・すべて元に戻す・評価する・この形で決める。区間を出せない候補では何も出さない。
 * `decide`が`primary`のときは「この形で決める」をその画面の主役にする（スマホの専用の画面。PC は「ルート生成」が主役）。
 */
export function SpliceActions({
  displayed,
  appliedCount,
  onUndo,
  onReset,
  onPreview,
  previewing,
  onApply,
  applying,
  sameRouteName,
  decide,
}: Pick<
  RouteSplicePanelProps,
  | "displayed"
  | "appliedCount"
  | "onUndo"
  | "onReset"
  | "onPreview"
  | "previewing"
  | "onApply"
  | "applying"
  | "sameRouteName"
> & { decide?: "primary" }) {
  const t = useTranslations("route.splice");
  if (unavailableFor(displayed)) return null;
  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5">
      {appliedCount > 0 && (
        <>
          <Button onClick={onUndo} usage={t("undoUsage")}>
            <UndoIcon />
            {t("undo")}
          </Button>
          <Button onClick={onReset} usage={t("resetUsage")}>
            <UndoAllIcon />
            {t("reset")}
          </Button>
        </>
      )}
      <Button onClick={onPreview} disabled={appliedCount === 0} aria-busy={previewing} usage={t("previewUsage")}>
        <RouteDiffIcon />
        {t("preview")}
      </Button>
      {/* 同じ道なら押しても新しく足さずにその候補を選ぶので、決める操作を出さず、知らせの行の切り替えに替える。 */}
      {sameRouteName === null && (
        <Button
          variant={decide}
          onClick={onApply}
          disabled={appliedCount === 0}
          aria-busy={applying}
          usage={t("applyUsage")}
        >
          <NewRouteIcon />
          {t("apply")}
        </Button>
      )}
    </div>
  );
}

/**
 * 入れ替えの結果: 評価の案内か大きい軸の差・同じ道の候補への切り替え・失敗の理由と、距離・時間・負荷の表と要因ごとの差の棒。
 * `tableClassName`は表と棒にだけ付ける（スマホの板で、引き上げた段にだけ出す）。
 */
export function SpliceResults({
  displayed,
  appliedCount,
  preview,
  sameRouteName,
  onApply,
  applying,
  error,
  catalog,
  tableClassName,
}: Pick<
  RouteSplicePanelProps,
  "displayed" | "appliedCount" | "preview" | "sameRouteName" | "onApply" | "applying" | "error" | "catalog"
> & { tableClassName?: string }) {
  const t = useTranslations("route.splice");
  if (unavailableFor(displayed)) return null;
  const deltas = preview ? penaltyDeltas(displayed, preview, catalog) : [];
  // 案内の行が出しているもの（大きい軸の差・動かない・評価する案内）。入れ替える前の押し方は上の帯が出す。
  const hintState = deltas.length > 0 ? "deltas" : preview ? "unchanged" : appliedCount > 0 ? "awaiting-preview" : null;
  return (
    <>
      {hintState !== null && (
        <p className={textVariants({ variant: "hint" })} data-state={hintState}>
          {hintState === "deltas" ? (
            deltas.slice(0, LABELLED_DELTA_COUNT).map((item) => (
              <span className="mr-2.5" key={item.axisId}>
                {item.label} {formatDelta(item.delta, 1)}
                {MINUTE_UNIT}
              </span>
            ))
          ) : // 評価済みで棒が空なのは、どの軸の差も棒に出す下限に届かないとき。押す案内を残すと押しても変わらない。
          hintState === "unchanged" ? (
            t("noChange")
          ) : (
            <GuideText text={t("previewHint")} />
          )}
        </p>
      )}

      {sameRouteName !== null && (
        <SplitRow
          start={<p className={textVariants({ variant: "hint" })}>{t("sameRoute", { name: sameRouteName })}</p>}
          end={
            <Button onClick={onApply} aria-busy={applying} usage={t("switchToSameUsage")}>
              {t("switchToSame", { name: sameRouteName })}
            </Button>
          }
        />
      )}

      {error && <ErrorText>{error}</ErrorText>}

      <div className={cn("flex flex-col gap-1.5", tableClassName)}>
        <SpliceMetricGrid displayed={displayed} preview={preview} />
        {/* 軸別は元・編集後の2本を並べず、差だけの1本にする。中央が0で、左が楽になった側。 */}
        {deltas.length > 0 && <SpliceDeltaBar deltas={deltas} />}
      </div>
    </>
  );
}

/** PC の「ルートの候補」の区分に出す、区間の入れ替えの編集面（上の帯・操作・結果を1つの面に積む）。 */
export default function RouteSplicePanel(props: RouteSplicePanelProps) {
  return (
    <section
      className={cn(cardVariants({ variant: "outline" }), "flex flex-col gap-1.5 rounded-lg bg-surface-2")}
      aria-labelledby={HEADING_ID}
    >
      <SpliceScreenBar {...props} headingLevel="h3" />
      <SpliceActions {...props} />
      <SpliceResults {...props} />
    </section>
  );
}
