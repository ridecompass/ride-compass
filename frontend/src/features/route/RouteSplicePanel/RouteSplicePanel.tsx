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
import { Button } from "@/components/ui/Button/Button";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import { textVariants, typeRole } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";
import { cardVariants } from "@/components/ui/Card/Card";

interface RouteSplicePanelProps {
  /** 編集の元。1本に固定で、地図で他候補を押しても変わらない。 */
  displayed: RouteCandidate;
  /** 適用済みの乗り換えの数。 */
  appliedCount: number;
  /** 次に選べる乗り換えがあるか（無ければ「他の候補と別の道を通る区間がありません」）。 */
  hasAlternatives: boolean;
  /** 直前の1手を戻す。 */
  onUndo: () => void;
  /** 乗り換えをすべて取り消して元のルートへ戻す。 */
  onReset: () => void;
  /** 「差分を見る」で評価した、いまの組み合わせの候補。まだ見ていなければnull。 */
  preview: RouteCandidate | null;
  /** 評価した組み合わせと同じ道を通る、一覧の候補の名前。無ければnull（あれば作成の操作は、新しく足さずにこの候補を選ぶ切り替えになる）。 */
  sameRouteName: string | null;
  /** 差分の評価を待っている間はtrue。 */
  previewing: boolean;
  /** いまの組み合わせを評価して結果を出す。 */
  onPreview: () => void;
  onApply: () => void;
  /** 合成した経路の評価を待っている間はtrue。 */
  applying: boolean;
  /** 合成に失敗した理由。押した場所から見えないと「押しても何も起きない」になる。 */
  error: string | null;
  /** 編集をやめて候補の一覧へ戻る。 */
  onCancel: () => void;
  /** 費用の軸の一覧（差分バーのラベルと色の正本）。 */
  catalog: PenaltyCatalog;
}

/** 難所の差（分）がこれ未満の軸は差分バーへ出さない（1pxの破片が並ぶと読めない）。 */
const MIN_PENALTY_DELTA_MINUTES = 0.1;
/** 差分バーの下へ数値を書く軸の数。大きい順。 */
const LABELLED_DELTA_COUNT = 2;

/** 元→編集後で難所（分）が動いた軸（大きい順）。減った軸は負、増えた軸は正。片側にしか無い軸は、無い側を0と数える。 */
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

export default function RouteSplicePanel({
  displayed,
  appliedCount,
  hasAlternatives,
  onUndo,
  onReset,
  preview,
  sameRouteName,
  previewing,
  onPreview,
  onApply,
  applying,
  error,
  onCancel,
  catalog,
}: RouteSplicePanelProps) {
  const t = useTranslations("route.splice");
  // `edge_ids`が空の候補では区間を出せない。
  const unavailable = displayed.edge_ids.length === 0;
  const deltas = preview ? penaltyDeltas(displayed, preview, catalog) : [];
  // 下の案内の行が出しているもの（大きい軸の差・動かない・差分を見る案内・乗り換える案内・乗り換え先が無い）。
  const hintState =
    deltas.length > 0
      ? "deltas"
      : preview
        ? "unchanged"
        : appliedCount > 0
          ? "awaiting-preview"
          : hasAlternatives
            ? "choosing"
            : "no-alternatives";

  return (
    <section
      className={cn(
        cardVariants({ variant: "outline" }),
        "flex flex-col gap-1.5 rounded-lg border-[var(--color-border)] bg-[var(--color-surface-2)]",
      )}
      aria-labelledby="splice-heading"
    >
      {/* 狭いスマホの幅では、右の操作をまとめて次の行の右端へ折り返す。 */}
      <div className="flex flex-wrap items-center gap-x-1 gap-y-1.5">
        <Button
          usage={t("cancelUsage")}
          variant="ghost"
          size="bare"
          className={cn(typeRole.body, "-ml-2 px-0.5")}
          aria-label={t("cancel")}
          onClick={onCancel}
        >
          ‹
        </Button>
        <h3 className={cn(textVariants({ variant: "heading" }), "font-semibold whitespace-nowrap")} id="splice-heading">
          {t("heading")}
        </h3>
        {/* 使い方は画面へ書かずここへ置く（設計原則「冗長なものは削る」）。 */}
        {/* 押す所（24px四方）の余りを両脇の間に重ね、デスクトップのパネルの幅に1行で収める。「‹」は余りをカードの余白へ寄せる。 */}
        <InfoPopover triggerAriaLabel={t("info")} triggerClassName="-mx-1">
          <GuideText text={t("guide")} />
        </InfoPopover>
        {appliedCount > 0 && (
          <span className={cn(textVariants({ variant: "hint" }), "ml-1 whitespace-nowrap")}>
            {t("applied", { count: String(appliedCount) })}
          </span>
        )}
        {!unavailable && (
          <div className="ml-auto flex items-center gap-1.5">
            {appliedCount > 0 && (
              <>
                <Button size="panelIcon" onClick={onUndo} aria-label={t("undo")} usage={t("undoUsage")}>
                  <UndoIcon size={18} />
                </Button>
                <Button size="panelIcon" onClick={onReset} aria-label={t("reset")} usage={t("resetUsage")}>
                  <UndoAllIcon size={18} />
                </Button>
              </>
            )}
            <Button
              size="panelIcon"
              onClick={onPreview}
              disabled={appliedCount === 0}
              aria-busy={previewing}
              aria-label={t("preview")}
              usage={t("previewUsage")}
            >
              <RouteDiffIcon size={18} />
            </Button>
            {/* 同じ道なら押しても新しく足さずにその候補を選ぶので、作成を出さず、知らせの行の切り替えに替える。 */}
            {sameRouteName === null && (
              <Button
                size="panelIcon"
                onClick={onApply}
                disabled={appliedCount === 0}
                aria-busy={applying}
                aria-label={t("apply")}
                usage={t("applyUsage")}
              >
                <NewRouteIcon size={18} />
              </Button>
            )}
          </div>
        )}
      </div>

      {unavailable ? (
        <p className={textVariants({ variant: "hint" })}>{t("unavailable")}</p>
      ) : (
        <>
          <SpliceMetricGrid displayed={displayed} preview={preview} />

          {/* 軸別は元・編集後の2本を並べず、差だけの1本にする。中央が0で、左が楽になった側。 */}
          {deltas.length > 0 && <SpliceDeltaBar deltas={deltas} />}

          {sameRouteName !== null && (
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <p className={textVariants({ variant: "hint" })}>{t("sameRoute", { name: sameRouteName })}</p>
              <Button onClick={onApply} aria-busy={applying} usage={t("switchToSameUsage")}>
                {t("switchToSame", { name: sameRouteName })}
              </Button>
            </div>
          )}

          {error && <ErrorText>{error}</ErrorText>}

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
            ) : hintState === "awaiting-preview" ? (
              <GuideText text={t("previewHint")} />
            ) : hintState === "choosing" ? (
              t("tapHint")
            ) : (
              t("noAlternatives")
            )}
          </p>
        </>
      )}
    </section>
  );
}
