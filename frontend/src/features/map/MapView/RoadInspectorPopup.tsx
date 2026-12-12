"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { translate } from "@/i18n/config";
import { isStaleFrameError, withFreshFrames } from "@/features/map/useTimeFrames";
import { useState } from "react";
import { PopupHeader } from "@/components/MapPopup/MapPopupParts";
import { isDebugEnabled } from "@/lib/debugLog";
import { getQueryClient } from "@/lib/queryClient";
import { fetchRoadInspection, type RideConditions, type RoadInspection } from "@/features/map/regionApi";
import type { CostPreference } from "@/types/route";
import { LEGEND_SWATCH_RING_CLASS, legendSwatchBackground } from "@/lib/mapDisplay/legendFilter";
import type { RoadTrackRow } from "@/lib/mapDisplay/roadTracks";
import {
  roadDisplayName,
  roadFactRows,
  roadFactSummary,
  roadFeatureKey,
  roadTagRows,
  roadWayId,
  type RoadFactRow,
  type RoadAtProperties,
} from "./roadFacts";
import { Button } from "@/components/ui/Button/Button";
import { RetryIcon } from "@/components/ui/icons/lucideIcons";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import PenaltyBreakdown from "@/components/MapPopup/PenaltyBreakdown";
import { textVariants } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { factText, penaltyRows } from "@/lib/routePenalty";

interface RoadInspectorPopupProps {
  properties: RoadAtProperties;
  /** 押した道の線が入る凡例の行の全部（上の帯の線の見本の色。2つ以上の区分に当たる道は区分ごとに並べる）。 */
  tracks: readonly RoadTrackRow[];
  /** 地図が今指定している走行の条件。レンズの値はこの条件で求める。 */
  conditions: RideConditions;
  /** 利用者のつまみと倍率（ルート生成へ送るのと同じもの）。費用のレンズの値をこの値で求める。 */
  costPreference: CostPreference;
}

const hintClass = cn(textVariants({ variant: "hint" }), "m-0");

// 地図の道をクリックしたときの中身。答えるのは「この道は何者で、どれだけの負荷か」。開いたら負荷を取りに行く。
// 開いたときに見せるのは上の帯（名前・路面など）と負荷だけで、属性は畳む（地図の上の小さな枠に収めるため）。
export default function RoadInspectorPopup({
  properties,
  tracks,
  conditions,
  costPreference,
}: RoadInspectorPopupProps) {
  const t = useTranslations("map.roadInspector");
  const tCommon = useTranslations("common");
  // 負荷は道・走行の条件・利用者の値ごとに持つ（値を変えたら取り直す）。条件は開いたときのものに留める——出発時刻は「今」へ
  // 5分刻みで進むので、今の条件で引き直すと開いている間に負荷が消える。
  const [opened, setOpened] = useState(conditions);
  const name = roadDisplayName(properties);
  const summary = roadFactSummary(properties);
  const featureKey = roadFeatureKey(properties);
  const wayId = roadWayId(properties);
  const inspectable = featureKey != null;
  const inspector = useQuery(
    {
      queryKey: ["road-inspector", featureKey, opened, costPreference],
      queryFn: async () => {
        const value = await withFreshFrames(fetchRoadInspection(featureKey!, opened, costPreference));
        if (value === null) throw new Error("この道の値が返りませんでした");
        return value;
      },
      // コマの一覧が届くまでは取らない。
      enabled: inspectable && opened.lensFrame !== undefined,
      // 同じ道を同じ条件・利用者の値で開き直したときは、前に取った負荷を出す。
      staleTime: Infinity,
    },
    getQueryClient(),
  );
  // コマの一覧が届く前に開いたら、届いたときの今の条件で取る（開いたときの条件はコマを持たず、取りに行けない）。
  if (opened.lensFrame === undefined && conditions.lensFrame !== undefined) {
    setOpened(conditions);
  }
  // 開いている間にコマが切れて断られたら、読み直した一覧の今のコマの条件で取り直す（開いたときの印のままでは断られ続ける）。
  if (
    isStaleFrameError(inspector.error) &&
    (conditions.lensFrame !== opened.lensFrame || conditions.roadSurfaceFrame !== opened.roadSurfaceFrame)
  ) {
    setOpened(conditions);
  }
  const result: RoadInspection | null = inspector.data ?? null;

  return (
    <div className="flex max-w-68 flex-col gap-1">
      <PopupHeader label={t("header")}>
        {tracks.map((track) => (
          <span
            key={track.key}
            aria-hidden="true"
            className={cn("inline-block h-1.5 w-4 flex-none rounded-sm", LEGEND_SWATCH_RING_CLASS)}
            style={{ background: legendSwatchBackground(track) }}
          />
        ))}
        <span className="min-w-0 wrap-anywhere">
          {name !== null && <span className="font-bold">{name}</span>}
          {summary.length > 0 && (
            <span className={cn(hintClass, "ml-1.5")}>{summary.join(tCommon("listSeparator"))}</span>
          )}
        </span>
      </PopupHeader>
      {inspectable && inspector.isPending && <p className={hintClass}>{t("loading")}</p>}
      {inspector.isError && (
        <p className={cn(hintClass, "flex items-center gap-1.5")}>
          {t("failed")}
          <Button usage={t("retryUsage")} variant="ghost" onClick={() => void inspector.refetch()}>
            <RetryIcon />
            {tCommon("retry")}
          </Button>
        </p>
      )}
      {result !== null && <LensValues lens={result.lens} />}
      <RoadAttributeRows properties={properties} result={result} />
      {isDebugEnabled() && wayId != null && <p className={hintClass}>{t("wayId", { id: String(wayId) })}</p>}
      {isDebugEnabled() && featureKey != null && <p className={hintClass}>{t("featureKey", { key: featureKey })}</p>}
    </div>
  );
}

type LensInspection = RoadInspection["lens"];

/** 区間の代償の秒を「+52秒」の形にする（道1本の区間は分に丸めると0ばかりになる）。 */
function sectionSeconds(seconds: number): string {
  return translate("map.roadInspector.addedSeconds", { seconds: String(Math.round(seconds)) });
}

/** 押したフィーチャーの、地図が塗っている向きの区間の代償の秒（総合と軸ごと）。「元の値」に切り替えると、軸ごとに秒の元の事実を
 * 出す（求められない事実の軸は出さない）。 */
function LensValues({ lens }: { lens: LensInspection }) {
  const t = useTranslations("map.roadInspector");
  const tCommon = useTranslations("common");
  const costCatalog = useCostAxisCatalog();
  const [view, setView] = useState("seconds");
  const slot = lens.painted;
  const values = lens[slot];
  if (values === null) return <p className={hintClass}>{t("closedDirection")}</p>;
  const rows = penaltyRows(Object.fromEntries(values.axes.map((axis) => [axis.axis_id, axis.seconds])), costCatalog);
  const factLabels = rows.flatMap((row) => values.facts[row.id]?.label ?? []);
  return (
    <div className="flex flex-col gap-1">
      {values.total_seconds === null && <p className={hintClass}>{t("noWind")}</p>}
      <div className="flex flex-wrap items-center gap-1.5">
        <p className={hintClass}>{t(slot === "along" ? "along" : "against")}</p>
        <ToggleGroup
          value={view}
          onValueChange={setView}
          aria-label={t("view")}
          usage={t("viewUsage", {
            facts: factLabels.length === 0 ? "" : t("viewFacts", { facts: factLabels.join(tCommon("listSeparator")) }),
          })}
          className="ml-auto"
        >
          <ToggleGroupItem value="seconds" className="py-0.5">
            {t("secondsView")}
          </ToggleGroupItem>
          <ToggleGroupItem value="facts" className="py-0.5">
            {t("factsView")}
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      {/* 事実の名前と単位は backend が付ける（ルートの一覧と同じ作り方）。 */}
      {view === "seconds" ? (
        <PenaltyBreakdown
          total={values.total_seconds === null ? null : sectionSeconds(values.total_seconds)}
          items={rows.flatMap((row) =>
            Math.round(row.seconds) === 0 ? [] : [{ row, text: sectionSeconds(row.seconds) }],
          )}
        />
      ) : (
        <PenaltyBreakdown
          total={null}
          items={rows.flatMap((row) => {
            const fact = values.facts[row.id];
            return fact === undefined ? [] : [{ row, text: factText(fact, row.label) }];
          })}
        />
      )}
    </div>
  );
}

/** 「項目: 値」の行の並び（項目の名前は重ならない）。 */
function FactList({ rows }: { rows: readonly RoadFactRow[] }) {
  return (
    <dl className="m-0 grid gap-0.5">
      {rows.map((row) => (
        <div key={row.label} className="grid grid-cols-[5.5rem_1fr] gap-1.5">
          <dt className={hintClass}>{row.label}</dt>
          <dd className="m-0 wrap-anywhere">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** この道の属性。押した所に近い道の答えから分かる事実に、負荷を取ったときに届くタグを足し、**同じ項目は1度だけ**出す（答えとタグの
 * 両方が持つ項目がある）。中は日本語で読める値だけにし、英語の生の値・登録外のタグ（`name`・`ref`等、OSM編集者が自由に
 * 書ける）は、数が読めないため、さらに畳んだ「その他のタグ」に置く。畳んでおく——走行中に読むものではなく、開いたままだと
 * 地図の上の枠からはみ出す。 */
function RoadAttributeRows({ properties, result }: { properties: RoadAtProperties; result: RoadInspection | null }) {
  const rows = [...roadFactRows(properties)];
  const tagged = result === null ? { rows: [], raw: [] } : roadTagRows({ highway: result.highway, ...result.tags });
  for (const row of tagged.rows) if (!rows.some((shown) => shown.label === row.label)) rows.push(row);
  const t = useTranslations("map.roadInspector");
  return (
    <details className="pt-1 [&_summary]:cursor-pointer border-t border-border">
      <summary className={hintClass} data-usage={t("attributesUsage")}>
        {t("attributes")}
      </summary>
      <FactList rows={rows} />
      {tagged.raw.length > 0 && (
        <details>
          <summary className={hintClass} data-usage={t("otherTagsUsage")}>
            {t("otherTags")}
          </summary>
          <FactList rows={tagged.raw} />
        </details>
      )}
    </details>
  );
}
