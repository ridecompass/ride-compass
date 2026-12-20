"use client";

import { useTranslations } from "next-intl";
import { Fragment, useContext, useEffect, useMemo, type ReactNode } from "react";
import { PopupHeader, PopupMapMarks, PopupMarkNumber } from "@/components/MapPopup/MapPopupParts";
import { Button } from "@/components/ui/Button/Button";
import { Dot } from "@/components/ui/Dot/Dot";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import { AxisMark } from "@/components/ui/icons/axisIconPalette";
import { ShowSectionOnMapIcon } from "@/components/ui/icons/lucideIcons";
import { roadLayerIcon } from "@/components/ui/icons/mapLayerIcons";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/Tabs/Tabs";
import { textVariants } from "@/components/ui/Text/Text";
import { ShortLabel } from "@/components/ui/ShortLabel/ShortLabel";
import type { ProfileLayer } from "@/features/route/RouteProfile/profileLayers";
import { avoidedStretches, DISTANCE_SHOWN, formatMetric } from "@/features/route/routeFigures";
import { useClientConfig } from "@/hooks/useClientConfig";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { useStoredState } from "@/hooks/useStoredState";
import { cn } from "@/lib/cn";
import { reachesMinute } from "@/lib/duration";
import { formatPenalty, penaltyRows } from "@/lib/routePenalty";
import { formatJstHourMinute } from "@/lib/time";
import type { RouteSegmentDetail, SectionFacts } from "@/types/route";
import { segmentRoadRows, type SegmentRoadRow } from "./segmentSummary";

/** 勾配（%）。向きが決まっていれば符号つきで、決まっていなければ大きさだけ。 */
const formatGrade = (grade: number, signed: boolean) =>
  signed ? `${grade >= 0 ? "+" : ""}${grade.toFixed(1)}%` : `${Math.abs(grade).toFixed(1)}%`;

/** 区間へ入る見込みの時刻（日本時間）。無ければ null。 */
function formatSegmentArrivalTime(iso: string | null): string | null {
  return iso === null ? null : formatJstHourMinute(new Date(iso));
}

/** 「区間を地図に表示」。区間を選んでも地図は動かないので、地図を区間へ寄せるのは押したときだけ（道のりのグラフの右上）。 */
export interface SectionOnMap {
  /** 選んだ区間が地図の見えている所の外にあるか。外ならボタンを色で目立たせる（地図に線と印が見えない理由の代わりに、次に押すものを見せる）。 */
  readonly outside: boolean;
  readonly onShow: () => void;
}

export function SectionOnMapButton({ onMap }: { onMap: SectionOnMap }) {
  const t = useTranslations("route.segment");
  return (
    // 隣の「情報」（`features/route/RouteProfile/ProfileLayerPicker.tsx: ProfilePickerButton`）と同じ高さと段にそろえ、区間が地図の外に
    // あるときだけ塗って目立たせる。
    <Button
      variant={onMap.outside ? "primary" : "float"}
      size="sm"
      className="shadow-none"
      aria-label={t("showOnMap")}
      aria-description={onMap.outside ? t("outsideMap") : undefined}
      usage={t("showOnMapUsage")}
      onClick={onMap.onShow}
    >
      <ShowSectionOnMapIcon />
      {t("showOnMapLabel")}
    </Button>
  );
}

const TAB_STORAGE_KEY = "ridecompass:segment-detail-tab";
const TABS = ["elevation", "burden", "road", "regulation"] as const;
/** ルートで決まるもの（負荷）を持たない道の並びのタブ。 */
const FACT_TABS = ["elevation", "road", "regulation"] as const;
type SegmentTab = (typeof TABS)[number];
/** タブに並べる行の数の上限。長い区間でもタブが伸びすぎない。 */
const MAX_ROWS = 4;
/** 坂の言葉の区切り（平均勾配の絶対値、%）。区切りの間は「ゆるい」「（言葉なし）」「急な」の順。 */
const SLOPE_STEPS = [1, 3, 6] as const;
/** 区間の周りの様子を上の帯の語で示すのは、その区分が区間のこの割合以上を占めるときだけ。 */
const SURROUNDINGS_SHARE = 0.3;
const SPARK_WIDTH = 160;
const SPARK_HEIGHT = 48;

/** 区間の平均勾配の言葉（ほぼ平坦・ゆるい登り・登り・急な登り、下りも同じ）。走る向きが決まっていなければ登りと下りを言わない（坂）。 */
function slopeWord(t: ReturnType<typeof useTranslations<"route.segment">>, mean: number, signed: boolean): string {
  const size = Math.abs(mean);
  if (size < SLOPE_STEPS[0]) return t("slopeFlat");
  const step = size < SLOPE_STEPS[1] ? "gentle" : size < SLOPE_STEPS[2] ? "plain" : "steep";
  return t("slope", { step, up: signed ? String(mean > 0) : "unknown" });
}

/** 区間の標高の形（形の点の標高を点ごとの道のりで結ぶ）。標高の無い区間は null。 */
function elevationPath(segment: SectionFacts): string | null {
  const meters = segment.point_distances_m;
  const points = segment.geometry?.coordinates ?? [];
  if (meters === null || points.length < 2 || points.some((point) => point.length < 3)) return null;
  const heights = points.map((point) => point[2]);
  const low = Math.min(...heights);
  // 平らな区間を画面いっぱいの坂に見せないよう、縦の幅は最低でも20mを取る。
  const span = Math.max(Math.max(...heights) - low, 20);
  // 点ごとの道のりはルートの始まりからなので、区間の始まりを左端にする。
  const start = meters[0];
  const length = meters[meters.length - 1] - start || 1;
  return heights
    .map((height, i) => {
      const x = ((meters[i] - start) / length) * SPARK_WIDTH;
      const y = SPARK_HEIGHT - 2 - ((height - low) / span) * (SPARK_HEIGHT - 4);
      return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

/** 道の事実の行（「路面 アスファルト」の項目と値）。 */
export interface RoadFactLine {
  readonly label: string;
  readonly value: string;
}

function RoadTab({ rows, facts }: { rows: readonly SegmentRoadRow[]; facts: readonly RoadFactLine[] }) {
  const t = useTranslations("route.segment");
  return (
    <div className="flex flex-col gap-1">
      {rows.length === 0 ? <p className="text-muted">{t("roadUnknown")}</p> : <RoadRows rows={rows} />}
      {facts.length > 0 && (
        <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5">
          {facts.map((fact) => (
            <div key={fact.label} className="contents">
              <dt className="text-muted">{fact.label}</dt>
              <dd className="m-0 truncate">{fact.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

function RoadRows({ rows }: { rows: readonly SegmentRoadRow[] }) {
  const t = useTranslations("route.segment");
  const { map_layers: roadLayers, avoidance } = useClientConfig().roadClasses;
  return (
    <ul className="flex flex-col gap-0.5">
      {rows.map((row, index) => {
        const level =
          row.level === null ? undefined : avoidance.levels.find((candidate) => candidate.key === row.level);
        const layer = roadLayers.find((candidate) => candidate.id === row.layer);
        // 層のまとまりの頭にだけ層の絵を置き、まとまりの間を少し空ける（道路の種類と路面のような違う話を、同じ並びに見せない）。
        const head = index === 0 || rows[index - 1].layer !== row.layer;
        const Icon = layer && head ? roadLayerIcon(layer.icon) : null;
        return (
          <li
            key={row.key}
            className={cn("grid grid-cols-[1rem_minmax(0,1fr)_3rem] items-center gap-1.5", head && index > 0 && "mt-1")}
          >
            <span aria-hidden="true" className="inline-flex text-muted">
              {Icon && <Icon size={14} />}
            </span>
            <span className="flex min-w-0 items-center gap-1">
              {level?.color && <Dot tone="none" style={{ backgroundColor: level.color }} />}
              <ShortLabel className="truncate" label={row.label} short={row.shortLabel} />
              {level && <span className="sr-only">{t("roadLevel", { level: level.name })}</span>}
            </span>
            {row.share !== null && (
              <span
                role="img"
                aria-label={t("roadShare", { percent: Math.round(row.share * 100) })}
                className="h-1.5 overflow-hidden rounded-sm bg-surface-hover"
              >
                <span className="block h-full" style={{ width: `${row.share * 100}%`, backgroundColor: row.color }} />
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** 道の並びに当たった警察の台帳の写しの規制を1件1行の種類と効く時で並べる。地図で指す所の無いもの（道を通る間に向きを問わず効く
 * もの）を先に、指す所のあるもの（一方通行・交差点で効くもの）を後に番号を付けて並べ、このタブを開いている間、同じ番号の印を地図の
 * その所に出す（向きは印が示す）。参考であることは右上の ⓘ にだけ置く。 */
function RegulationTab({ segment }: { segment: SectionFacts }) {
  const t = useTranslations("route.segment");
  const tCommon = useTranslations("common");
  const showMarks = useContext(PopupMapMarks);
  const rows = useMemo(() => {
    const placed = segment.regulations.filter((row) => row.latitude !== null);
    const ordered = [
      ...segment.regulations.filter((row) => row.latitude === null).map((row) => ({ row, number: null })),
      ...placed.map((row, index) => ({ row, number: index + 1 })),
    ];
    return ordered.length > MAX_ROWS ? ordered.slice(0, MAX_ROWS - 1) : ordered;
  }, [segment.regulations]);
  const rest = segment.regulations.length - rows.length;
  useEffect(() => {
    showMarks(
      rows.flatMap(({ row, number }) =>
        number === null || row.latitude === null || row.longitude === null
          ? []
          : [
              {
                number,
                latitude: row.latitude,
                longitude: row.longitude,
                bearingDeg: row.bearing_deg,
                exitBearingDeg: row.exit_bearing_deg,
              },
            ],
      ),
    );
    return () => showMarks([]);
  }, [rows, showMarks]);
  if (rows.length === 0) return <p className="text-muted">{t("regulationNone")}</p>;
  return (
    <div className="flex items-start gap-1.5">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <dl className="m-0 grid grid-cols-[auto_auto_minmax(0,1fr)] items-start gap-x-2 gap-y-1">
          {rows.map(({ row, number }) => (
            <div key={`${row.label}\n${row.when}\n${row.place}\n${number}`} className="contents">
              {number === null ? <span className="size-5" aria-hidden="true" /> : <PopupMarkNumber number={number} />}
              <dt className="font-bold whitespace-nowrap">{row.label}</dt>
              <dd className="m-0">{row.when}</dd>
            </div>
          ))}
        </dl>
        {rest > 0 && <p className="text-muted">{t("regulationRest", { count: rest })}</p>}
      </div>
      <InfoPopover triggerAriaLabel={tCommon("infoOf", { name: t("regulationReference") })}>
        {t("regulationReferenceNotice")}
      </InfoPopover>
    </div>
  );
}

function ElevationTab({ segment, signed }: { segment: SectionFacts; signed: boolean }) {
  const t = useTranslations("route.segment");
  const mean = segment.average_gradient_percent;
  const path = elevationPath(segment);
  if (mean === null) return <p className="text-muted">{t("slopeUnknown")}</p>;
  return (
    <div className="flex flex-col gap-1">
      {path !== null && (
        <svg aria-hidden="true" width={SPARK_WIDTH} height={SPARK_HEIGHT} className="text-muted-strong">
          <path d={`${path} L${SPARK_WIDTH},${SPARK_HEIGHT} L0,${SPARK_HEIGHT} Z`} className="fill-surface-hover" />
          <path d={path} fill="none" stroke="currentColor" strokeWidth={1.5} />
        </svg>
      )}
      <span className="font-bold">{slopeWord(t, mean, signed)}</span>
      {/* 平均は登って下る区間で打ち消し合うので、続く坂の最大を添えて坂の強さを伝える。 */}
      <span className={cn(textVariants({ variant: "hint" }), "inline-flex gap-2")}>
        <span>{t("mean", { grade: formatGrade(mean, signed) })}</span>
        {segment.sustained_gradient_percent !== null && (
          <span>{t("max", { grade: formatGrade(segment.sustained_gradient_percent, signed) })}</span>
        )}
      </span>
    </div>
  );
}

function BurdenTab({ segment }: { segment: RouteSegmentDetail }) {
  const t = useTranslations("route.segment");
  const costCatalog = useCostAxisCatalog();
  const { preferred_seconds, avoided_seconds } = segment.penalty;
  const { avoidance } = useClientConfig().roadClasses;
  // 避ける側の段で通した道（地図の両脇の破線の理由）を、区分と組んだ段と長さで「好む・避ける道」の行の下に添える。
  const avoided = avoidedStretches(segment).map((stretch) => ({
    key: `${stretch.row_key}.${stretch.level}`,
    label: t("burdenAvoided", {
      label: avoidance.rows.find((row) => row.key === stretch.row_key)?.label ?? stretch.row_key,
      level: avoidance.levels.find((level) => level.key === stretch.level)?.name ?? stretch.level,
    }),
    km: formatMetric(DISTANCE_SHOWN, stretch.distance_km),
  }));
  const rows = [
    ...penaltyRows(segment.penalty.axis_seconds, costCatalog).map((row) => ({
      key: row.id,
      mark: <AxisMark iconId={row.iconId} color={row.color} />,
      label: row.label,
      seconds: row.seconds,
    })),
    { key: "avoidance", mark: null, label: t("burdenAvoidance"), seconds: preferred_seconds + avoided_seconds },
  ]
    .filter((row) => reachesMinute(row.seconds))
    .sort((a, b) => Math.abs(b.seconds) - Math.abs(a.seconds));
  if (rows.length === 0) return <p className="text-muted">{t("burdenNone")}</p>;
  const shown = rows.length > MAX_ROWS ? rows.slice(0, MAX_ROWS - 1) : rows;
  const rest = rows.slice(shown.length);
  return (
    <ul className="flex flex-col gap-1">
      {shown.map((row) => (
        <Fragment key={row.key}>
          <li className="flex items-center gap-1">
            <span className="inline-flex w-4 justify-center">{row.mark}</span>
            <span className="truncate">{row.label}</span>
            <span className="ml-auto pl-2 font-bold whitespace-nowrap">{formatPenalty(row.seconds)}</span>
          </li>
          {row.key === "avoidance" &&
            avoided.map((stretch) => (
              <li key={stretch.key} className={cn(textVariants({ variant: "warning" }), "flex items-center gap-1")}>
                <span className="w-4" />
                <span className="truncate">{stretch.label}</span>
                <span className="ml-auto pl-2 whitespace-nowrap">{stretch.km}</span>
              </li>
            ))}
        </Fragment>
      ))}
      {rest.length > 0 && (
        <li className="flex items-center gap-1 text-muted">
          <span className="w-4" />
          <span>{t("burdenRest", { count: rest.length })}</span>
          <span className="ml-auto pl-2 whitespace-nowrap">
            {formatPenalty(rest.reduce((sum, row) => sum + row.seconds, 0))}
          </span>
        </li>
      )}
    </ul>
  );
}

/** 選んだ区間の小窓。上の帯に到着予定、その下に「標高・負荷・道路・規制」のタブ。1つのタブは1つのことだけを1つの形で
 * 見せる（標高＝区間の標高の形と坂の言葉、負荷＝分に丸めて1分以上の種類と分、道路＝区分と占める長さ、規制＝区間にかかる警察の台帳の
 * 写しの規制の種類と効く時）。タブの中身の大きさは中身に合わせ、幅はタブの列が入る幅から小窓の幅の上限まで（超える文は折り返す）。
 * 選んだタブは端末に覚え、次に押した区間でも同じタブで開く。 */
export default function SegmentDetail({
  segment,
  layers,
  label,
  facts = [],
  children,
}: {
  /** ルートの区間か、地図で押した道の事実（届く前はnullで、上の帯だけを出す）。押した道はルートで決まるもの（到着予定・負荷・
   * 規制の見込み・走る向き）を持たないので、負荷のタブを出さず、勾配は向きを付けずに言う。 */
  segment: SectionFacts | RouteSegmentDetail | null;
  /** グラフに重ねられる層の全部（「道路」のタブは、グラフで選んでいるかによらず帯の層の全部から組む）。 */
  layers: readonly ProfileLayer[];
  /** 上の帯の名前（読み上げ）。省くと区間の詳細。 */
  label?: string;
  /** 「道路」のタブの区分の下に並べる道の事実（押した道の路面等）。 */
  facts?: readonly RoadFactLine[];
  /** 上の帯の頭に置くもの（押した道の線の見本と名前）。 */
  children?: ReactNode;
}) {
  const t = useTranslations();
  const route = segment !== null && "penalty" in segment ? segment : null;
  const tabs = route === null ? FACT_TABS : TABS;
  const [stored, setTab] = useStoredState<SegmentTab>(TAB_STORAGE_KEY, t("route.segment.tabs"), "road");
  const tab = (tabs as readonly SegmentTab[]).includes(stored) ? stored : "road";
  const arrival = formatSegmentArrivalTime(route?.estimated_arrival_time ?? null);
  const { map_layers: roadLayers, avoidance } = useClientConfig().roadClasses;
  // 「道路」のタブの行と、区間の周りの様子（公園・水辺）の一番多い区分。
  const { roads, surroundings } = useMemo(() => {
    if (segment === null) return { roads: [], surroundings: null };
    const rows = segmentRoadRows(
      segment,
      layers,
      avoidance.rows,
      roadLayers.map((layer) => layer.id),
    );
    return {
      roads: rows.filter((row) => !row.surroundings).slice(0, MAX_ROWS),
      surroundings:
        rows.find((row) => row.surroundings && row.share !== null && row.share >= SURROUNDINGS_SHARE) ?? null,
    };
  }, [segment, layers, avoidance.rows, roadLayers]);
  return (
    <div className="flex flex-col gap-1 tabular-nums">
      <PopupHeader label={label ?? t("route.segment.header")}>
        {children}
        {arrival !== null && (
          <span className={cn(textVariants({ variant: "hint" }), "whitespace-nowrap")}>
            <span className="sr-only">{t("route.segment.arrivalPrefix")}</span>
            {t("route.figures.arrival", { time: arrival })}
          </span>
        )}
        {surroundings && (
          <span className={cn(textVariants({ variant: "hint" }), "whitespace-nowrap")}>
            {t("route.segment.along", { label: surroundings.label })}
          </span>
        )}
      </PopupHeader>
      {segment !== null && (
        <Tabs value={tab} onValueChange={(value) => setTab(value as SegmentTab)} className="w-max max-w-68 min-w-48">
          {/* 小窓の外枠（地図のボタンと同じ四角に近い角）に合わせ、帯と札の角も同じ小さな丸みにする。 */}
          <TabsList variant="segmented" aria-label={t("route.segment.tabs")} className="rounded-xs">
            {tabs.map((value) => (
              <TabsTrigger
                key={value}
                value={value}
                usage={t(`route.segment.tabUsage.${value}`)}
                className="rounded-xs"
              >
                {t(`route.segment.tab.${value}`)}
              </TabsTrigger>
            ))}
          </TabsList>
          <div className="mt-1.5">
            <TabsContent value="road">
              <RoadTab rows={roads} facts={facts} />
            </TabsContent>
            <TabsContent value="elevation">
              <ElevationTab segment={segment} signed={route !== null} />
            </TabsContent>
            {route !== null && (
              <TabsContent value="burden">
                <BurdenTab segment={route} />
              </TabsContent>
            )}
            <TabsContent value="regulation">
              <RegulationTab segment={segment} />
            </TabsContent>
          </div>
        </Tabs>
      )}
      {route?.regulation_margin && (
        // ルートは通る見込みの時間帯を前後に広げて交通規制を見込むので、地図（出発の時刻そのもので塗る）では規制の外に見える道もある。
        <span className={textVariants({ variant: "hint" })}>
          <InfoPopover
            label={t("route.segment.regulationMarginLabel")}
            labelClassName="inline-flex items-center gap-1"
            triggerAriaLabel={t("common.infoOf", { name: t("route.segment.regulationMarginLabel") })}
          >
            {t("route.segment.regulationMargin")}
          </InfoPopover>
        </span>
      )}
    </div>
  );
}
