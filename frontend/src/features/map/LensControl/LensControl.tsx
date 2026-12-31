"use client";

import { Callout } from "@/components/ui/Callout/Callout";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import type { LegendEntry } from "@/lib/mapDisplay/legendFilter";
import {
  LAYER_DATA_STATUS_LABELS,
  layerDataStatusNotice,
  type LayerDataStatus,
  type StatusNotice,
} from "@/features/map/layers/mapLayers";
import { UNSELECTED_LENS_ID, type LensId } from "@/lib/mapDisplay/routeStyleModes";
import { Button } from "@/components/ui/Button/Button";
import { ToggleGroup } from "@/components/ui/ToggleGroup/ToggleGroup";
import { textVariants } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";
import { Dot } from "@/components/ui/Dot/Dot";
import { ClearLensIcon } from "@/components/ui/icons/icons";
import { BurdenPaintIcon } from "@/components/ui/icons/lucideIcons";
import { LENS_QUANTITY_LABEL } from "@/lib/mapDisplay/costLensPaint";
import { useShownDataStatus } from "@/features/map/useShownDataStatus";
import { LensRow, type LensOption } from "./LensRow";
import { DisclosureMark } from "@/components/ui/icons/marks";

interface LensControlProps {
  lens: LensId;
  onLensChange: (id: LensId) => void;
  /** 総合と費用の軸の順のレンズ。 */
  axisOptions: readonly LensOption[];
  /** 総合のレンズ（名前は費用の軸の一覧の`total_lens.label`）。一覧が届くまで・取れない間・総合を数えない間はnull。 */
  totalLens: Pick<LensOption, "id" | "label"> | null;
  /** 今のレンズの凡例（ルートの前は道路、後はルートの線。どちらも呼ぶ側が組む）。 */
  legend: readonly LegendEntry[];
  /** 何も塗っていない間（`legend`に段が無い間）にピルへ淡く出す物差しの段（総合のレンズの凡例）。 */
  sampleLegend: readonly LegendEntry[];
  /** ルート確定済みか（レンズを選んでいないときに塗るものの名前が、ルートの前後で変わる）。 */
  hasDetail: boolean;
  /** 周りの道の塗りが引いている値の扱いの但し書き（前に出た予報の風で塗っている等）。無ければnull。 */
  caveat: string | null;
  /** 選べるレンズが無い理由（費用の軸の一覧が届くまで・取れない間）。届いていればnull。 */
  catalogNotice: StatusNotice | null;
  /** 今のレンズの取得の状態（塗っている間だけ）。塗りは失敗でもデータ無しでも同じ無彩色なので、印で見分ける。 */
  dataStatus?: LayerDataStatus;
}

/**
 * レンズ（地図を何で塗るか）の唯一の入口。地図の上のピルが今のレンズを示し、押すと一覧を開く。置き場は呼び出し側が決める。
 * 一覧は選んでも閉じず、選んでいる行をもう一度押すと外れる。
 */
export default function LensControl({
  lens,
  onLensChange,
  axisOptions,
  totalLens,
  legend,
  sampleLegend,
  hasDetail,
  caveat,
  catalogNotice,
  dataStatus: givenStatus,
}: LensControlProps) {
  const t = useTranslations("map.lens");
  const tCommon = useTranslations("common");
  // 画面の名前。コードの「レンズ」は画面には出さない（利用者が見る名前はこれだけ）。
  const lensScreenName = tCommon("burdenPaint");
  const [open, setOpen] = useState(false);
  const dataStatus = useShownDataStatus(givenStatus);
  const statusLabel = dataStatus ? LAYER_DATA_STATUS_LABELS[dataStatus] : undefined;
  const statusNotice = layerDataStatusNotice(dataStatus);
  // レンズを選んでいないときは、ルートの前は道路を塗らず、ルートの後はルートの線を総合で塗る（費用の軸の一覧が届く前と、取れない間は1色）。
  const unselected = lens === UNSELECTED_LENS_ID;
  const selected = axisOptions.find((option) => option.id === lens);
  // ピルに出す文字は、1つの種類で塗るときだけその名前にし、総合で塗るときと何も塗らないときは画面の名前の短い形にする。塗っているかは
  // 物差しの濃さが見せ、読み上げの名前は塗っているものを言う。
  const paintsTotal = totalLens !== null && (unselected ? hasDetail : lens === totalLens.id);
  const axisName = unselected || paintsTotal ? null : (selected?.label ?? lens);
  const paintedName = paintsTotal ? totalLens.label : axisName;
  // 何も塗っていない（選んでおらず、ルートの線も塗っていない）間だけ、見本の段を淡く出す。選んだレンズの段が無い間は描かない。
  const painting = legend.some((entry) => !entry.isFallback);
  const scale = painting ? legend : unselected ? sampleLegend : [];
  // 物差しには数を添えない。色は今の重みで決まり、段の境目を道の事実の値で書くと重みを変えたときに色と食い違う。道ごとの値は、
  // 道を押した小窓が出す。

  return (
    <div className="pointer-events-auto min-w-0 max-w-56">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="float"
            size="mapPill"
            className="max-w-full"
            aria-label={
              paintedName === null
                ? t("pill", { name: lensScreenName })
                : t("pillWithLabel", { name: lensScreenName, label: paintedName })
            }
            title={statusLabel}
            usage={t("pillUsage", { quantity: LENS_QUANTITY_LABEL })}
          >
            {/* 道のりのグラフの「負荷の色分け」の切り替えと同じ絵で、どちらも同じ入口と分かるようにする。 */}
            <BurdenPaintIcon size={14} />
            <span className="flex-shrink-0">{axisName ?? tCommon("burdenPaintShort")}</span>
            {dataStatus && <Dot aria-hidden="true" tone={dataStatus} />}
            {/* 楔の形で、道を1本の物差しで塗る入口と読ませる。何も塗っていない間も見本の段を淡く出し、形をいつも見せる。 */}
            <LensScale entries={scale} muted={!painting} />
            <DisclosureMark className="flex-none text-muted" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          scroll
          className="w-[min(24rem,calc(100vw-1.5rem))] px-3 py-2.5 rounded-sm"
          side="bottom"
          align="start"
        >
          <p className={cn(textVariants({ variant: "heading" }), "mb-1.5")}>{lensScreenName}</p>
          {/* ピルの状態ドットの意味。titleはスマホでは出ないため、開いた先で文として読ませる。 */}
          {statusNotice && (
            <Callout tone={statusNotice.tone} className="mb-1.5" role="status">
              {statusNotice.text}
            </Callout>
          )}
          {caveat && (
            <Callout tone="warning" className="mb-1.5">
              {caveat}
            </Callout>
          )}
          {catalogNotice !== null && (
            <Callout tone={catalogNotice.tone} className="mb-1.5" role="status">
              {catalogNotice.text}
            </Callout>
          )}
          <ToggleGroup
            variant="radioList"
            deselectable
            value={unselected ? "" : lens}
            onValueChange={(id) => onLensChange(id === "" ? UNSELECTED_LENS_ID : id)}
            aria-label={lensScreenName}
            usage={t("listUsage", { quantity: LENS_QUANTITY_LABEL })}
          >
            {axisOptions.map((option) => (
              <LensRow key={option.id} option={option} />
            ))}
          </ToggleGroup>
          <div className="mt-1.5 flex justify-end gap-1 pt-1.5 border-t border-border">
            <Button
              variant="text"
              size="sm"
              onClick={() => onLensChange(UNSELECTED_LENS_ID)}
              disabled={unselected}
              usage={t("clearUsage", { total: String(totalLens !== null) })}
            >
              <ClearLensIcon />
              {t("clear")}
            </Button>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}

/** 段の色を左から右へなめらかにつなぎ、高さが少→多へ増す楔の形の物差し。受け皿の行は段に数えず、段が無ければ何も描かない。 */
function LensScale({ entries, muted }: { entries: readonly LegendEntry[]; muted: boolean }) {
  const gradientId = useId();
  const bands = entries.filter((entry) => !entry.isFallback);
  if (bands.length === 0) return null;
  return (
    // 狭いときは隣の名前より先に縮める。ボタンが中の svg の大きさと縮みを決めるので、包みの span で大きさを持たせる。
    <span aria-hidden="true" className={`flex h-3 w-7 min-w-0 shrink-8 ${muted ? "opacity-55" : ""}`}>
      <svg viewBox="0 0 44 12" preserveAspectRatio="none" style={{ width: "100%", height: "100%" }}>
        <defs>
          <linearGradient id={gradientId}>
            {bands.map((band, i) => (
              <stop key={band.key} offset={`${(i / Math.max(1, bands.length - 1)) * 100}%`} stopColor={band.color} />
            ))}
          </linearGradient>
        </defs>
        <polygon points="0,11 0,7 44,1 44,11" fill={`url(#${gradientId})`} />
      </svg>
    </span>
  );
}
