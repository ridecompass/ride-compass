"use client";

import type { ReactNode } from "react";
import {
  LAYER_DATA_STATUS_LABELS,
  layerDataStatusNotice,
  type LayerDataStatus,
  type MapLayerCategory,
  type MapLayerId,
} from "@/features/map/layers/mapLayers";
import { useRowDetails } from "@/features/map/LegendCheckboxList/LegendRow";
import { Callout } from "@/components/ui/Callout/Callout";
import { Checkbox } from "@/components/ui/Checkbox/Checkbox";
import type { MapIconComponent } from "@/components/ui/icons/icons";
import { cn } from "@/lib/cn";
import { Dot } from "@/components/ui/Dot/Dot";
import { ControlRow } from "@/components/ui/ControlRow/ControlRow";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import { useShownDataStatus } from "@/features/map/useShownDataStatus";
import { LegendBand } from "@/features/map/LegendBand/LegendBand";
import { ZoomToShowButton } from "@/features/map/ZoomToShowButton/ZoomToShowButton";
import { textVariants } from "@/components/ui/Text/Text";
import { translate } from "@/i18n/config";
import LegendDetails, { type LegendFilterSummaryAxis } from "./LegendDetails";

export interface OverlayLayerChip {
  id: MapLayerId;
  label: string;
  icon: MapIconComponent;
  on: boolean;
  /** 行のtitle（ONにすると何が出るか）。 */
  title?: string;
  /** 「ONにしても今は地図に何も出ない」理由（例:「拡大すると表示します」）。ある間は、行と▾の中の凡例のチェックを、押すと描ける
   * 拡大率まで地図を拡大する拡大の印にする（文は画面に出さない）。 */
  notice?: string | null;
  /** ▾を開いたときの、軸ごとの全カテゴリの内訳（表示中・非表示のどちらも含む）。 */
  legendDetails?: readonly LegendFilterSummaryAxis[];
  category?: MapLayerCategory;
  /** 行の▾から凡例の上に開く説明（短い説明を頭の文に、補足を次の行からつないだ文）。 */
  panelHint?: string;
  /** データの取得状態。ONの間だけ状態のドットと▾の中の一文で出す。 */
  dataStatus?: LayerDataStatus;
  /** 描いている値の扱いの但し書き（前に出た予報の値を描いている等）。ONの間だけ▾の中の凡例の上に出す。 */
  caveat?: string;
}

export interface LegendHandlers {
  /** ▾の中の1行の表示/非表示を切り替える（`axisId`を持つ軸だけ）。保存先はレンズの凡例と同じ。 */
  onLegendEntryToggle: (axisId: string, key: string) => void;
  /** ▾の中の1軸をまとめて表示/非表示にする。 */
  onLegendAxisSetHidden: (axisId: string, hiddenKeys: string[]) => void;
  /** 層`id`を描ける拡大率まで地図を拡大する（中心は動かさない）。 */
  onZoomToLayer: (id: MapLayerId) => void;
}

export const FILTERED_LABEL = translate("map.overlay.filtered");

/** 凡例の絞り込みで一部を隠している合図（漏斗の形）。絞り込みは保存されるため、欠けた地図を「データが無い」と読ませない。 */
export function FilteredMark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block h-2 w-2.5 flex-shrink-0 bg-current [clip-path:polygon(0_0,100%_0,62%_50%,62%_100%,38%_100%,38%_50%)]",
        className,
      )}
    />
  );
}

/** ONのレイヤーが凡例の絞り込みで一部を隠しているか。OFFの間と、今の拡大率で描かない間（`notice`）は地図に何も出さないため数えない。 */
export function isLegendFiltered(layer: OverlayLayerChip): boolean {
  return layer.on && !layer.notice && (layer.legendDetails ?? []).some((axis) => axis.hiddenKeys.length > 0);
}

/** ▾で開く凡例の中身。無ければ▾自体を出さない（開いても空になる）。 */
function panelContentFor(layer: OverlayLayerChip, handlers: LegendHandlers): ReactNode {
  // 状態のドットの意味を文で読ませる置き場は▾の中（`title`はスマホでは出ない）。地図に描かない間（`notice`）は、取得状態と
  // 描いている値の但し書きは当たらないので出さない。
  const drawn = layer.on && !layer.notice;
  const status = drawn ? layerDataStatusNotice(layer.dataStatus) : null;
  const caveat = drawn ? layer.caveat : undefined;
  const axes = layer.legendDetails ?? [];
  if (!status && !caveat && axes.length === 0) return null;
  return (
    <>
      {status && (
        <Callout tone={status.tone} className="mb-2" role="status">
          {status.text}
        </Callout>
      )}
      {caveat && (
        <Callout tone="warning" className="mb-2">
          {caveat}
        </Callout>
      )}
      <LegendDetails
        axes={axes}
        onEntryToggle={handlers.onLegendEntryToggle}
        onAxisSetHidden={handlers.onLegendAxisSetHidden}
        onZoomToShow={layer.notice ? () => handlers.onZoomToLayer(layer.id) : undefined}
      />
    </>
  );
}

/** 一覧の1行。チェックで地図に出し入れし、▾で説明と凡例を行のすぐ下に開く。▾はチェックの`label`の外に置く——中に置くと、
 * 押したときに出し入れまで切り替わる。 */
export default function OverlayLayerRow({
  layer,
  handlers,
  onToggle,
}: {
  layer: OverlayLayerChip;
  handlers: LegendHandlers;
  onToggle: (id: MapLayerId, on: boolean) => void;
}) {
  const dataStatus = useShownDataStatus(layer.dataStatus);
  // 説明と凡例は、行の右の開閉の印1つで一緒に開く（説明を上、凡例を下）。
  const legend = panelContentFor({ ...layer, dataStatus }, handlers);
  const details = useRowDetails(
    layer.label,
    layer.panelHint || legend ? (
      <>
        {layer.panelHint && (
          <p className={cn(textVariants({ variant: "note" }), "mb-1.5 whitespace-normal text-muted")}>
            <GuideText text={layer.panelHint} />
          </p>
        )}
        {legend}
      </>
    ) : null,
  );
  // 今は地図に描かない層は、チェックをON/OFFによらず押すと拡大する拡大の印にし、アイコンと名前を薄くし、取得状態の丸を出さない。
  const outOfZoom = Boolean(layer.notice);
  const showStatusDot = layer.on && dataStatus != null && !outOfZoom;
  const filtered = isLegendFiltered(layer);
  const notes = [
    showStatusDot ? LAYER_DATA_STATUS_LABELS[dataStatus!] : undefined,
    filtered ? FILTERED_LABEL : undefined,
  ]
    .filter(Boolean)
    .join(translate("common.listSeparator"));
  const title = notes ? (layer.title ? `${layer.title}（${notes}）` : notes) : layer.title;
  return (
    <li className="text-body flex flex-col">
      <ControlRow
        name={
          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5" title={title}>
            {outOfZoom ? (
              <ZoomToShowButton target={layer.label} onPress={() => handlers.onZoomToLayer(layer.id)} />
            ) : (
              <Checkbox
                checked={layer.on}
                onCheckedChange={() => onToggle(layer.id, !layer.on)}
                aria-label={layer.label}
              />
            )}
            <span
              aria-hidden="true"
              className={cn("inline-flex w-5 flex-shrink-0 justify-center", outOfZoom && "opacity-50")}
            >
              <layer.icon size={16} />
            </span>
            <span className={cn("min-w-0 flex-1", outOfZoom && "opacity-50")}>
              <GuideText text={layer.label} />
            </span>
            {/* 地図に描いている層だけ、地図で見えている段（凡例で隠していない行）を見本として並べ、凡例を開かずに線と行を結べるようにする。 */}
            {layer.on &&
              !outOfZoom &&
              (layer.legendDetails ?? []).map((axis) => (
                <LegendBand
                  key={axis.label}
                  entries={axis.legend.filter((entry) => !axis.hiddenKeys.includes(entry.key))}
                />
              ))}
            {showStatusDot && <Dot aria-hidden="true" tone={dataStatus} />}
            {filtered && <FilteredMark />}
          </label>
        }
        control={details.toggle}
      />
      {details.region}
    </li>
  );
}
