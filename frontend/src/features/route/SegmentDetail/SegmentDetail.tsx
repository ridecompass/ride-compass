"use client";

import { useTranslations } from "next-intl";
import { useContext, useMemo, type ReactNode } from "react";
import { PopupHeader, PopupMarkNumber, PopupTab, REGULATION_TAB } from "@/components/MapPopup/MapPopupParts";
import { Badge } from "@/components/ui/Badge/Badge";
import { Button } from "@/components/ui/Button/Button";
import { Dot } from "@/components/ui/Dot/Dot";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import { AxisMark } from "@/components/ui/icons/axisIconPalette";
import { ShowSectionOnMapIcon } from "@/components/ui/icons/lucideIcons";
import { roadLayerIcon } from "@/components/ui/icons/mapLayerIcons";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/Tabs/Tabs";
import { textVariants } from "@/components/ui/Text/Text";
import { ShortLabel } from "@/components/ui/ShortLabel/ShortLabel";
import { lensLevel, levelShade } from "@/features/route/RouteProfile/burdenProfile";
import type { ProfileLayer } from "@/features/route/RouteProfile/profileLayers";
import { useClientConfig } from "@/hooks/useClientConfig";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { cn } from "@/lib/cn";
import { costLensColorOf, LENS_SECONDS_UNIT } from "@/lib/mapDisplay/costLensPaint";
import type { MapTheme } from "@/lib/mapTheme";
import { POPUP_ROWS_MAX, regulationRows } from "@/lib/regulationRows";
import { costAxisColor, pendingCatalogLabel } from "@/lib/routePenalty";
import { formatJstHourMinute } from "@/lib/time";
import { vocabulary } from "@/types/generated/vocabulary";
import type { RouteSegmentDetail, SectionFacts } from "@/types/route";
import { segmentRoadRows, type SegmentRoadRow } from "./segmentSummary";

/** 勾配（%）。向きが決まっていれば符号つきで、決まっていなければ大きさだけ。 */
const formatGrade = (grade: number, signed: boolean) =>
  signed ? `${grade >= 0 ? "+" : ""}${grade.toFixed(1)}%` : `${Math.abs(grade).toFixed(1)}%`;

/** 区間へ入る見込みの時刻（日本時間）。無ければ null。 */
function formatSegmentArrivalTime(iso: string | null): string | null {
  return iso === null ? null : formatJstHourMinute(new Date(iso));
}

/** 「区間へ移動」。区間を選んでも地図は動かないので、地図を区間へ寄せるのは押したときだけ（道のりのグラフの右上）。 */
export interface SectionOnMap {
  /** 選んだ区間が地図の見えている所の外にあるか。外ならボタンを色で目立たせる（地図に線と印が見えない理由の代わりに、次に押すものを見せる）。 */
  readonly outside: boolean;
  readonly onShow: () => void;
}

export function SectionOnMapButton({ onMap }: { onMap: SectionOnMap }) {
  const t = useTranslations("route.segment");
  return (
    // 区間が地図の外にあるときだけ塗って目立たせる。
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

const TABS = ["elevation", "burden", "road", REGULATION_TAB] as const;
/** ルートで決まるもの（負荷）を持たない道の並びのタブ。 */
const FACT_TABS = ["elevation", "road", REGULATION_TAB] as const;
type SegmentTab = (typeof TABS)[number];
/** 絵で塗る坂の段の下限（勾配の絶対値、%）。急な段ほど濃く塗る。 */
const SLOPE_STEPS = [3, 6] as const;
const slopeLevel = (grade: number) => lensLevel(SLOPE_STEPS, Math.abs(grade));
/** 区間の周りの様子を上の帯の語で示すのは、その区分が区間のこの割合以上を占めるときだけ。 */
const SURROUNDINGS_SHARE = 0.3;
const SPARK_WIDTH = 160;
const SPARK_HEIGHT = 48;

/** 絵の中の坂1つ。`level`は`SLOPE_STEPS`の段（1から）、`points`は坂の上の線の点（svg の座標の文字）。 */
type SlopeShape = { readonly level: number; readonly points: string[] };

/**
 * 区間の標高の形（形の点の標高を点ごとの道のりで結ぶ線）と、その中の坂。標高の無い区間は null。
 * 坂の段は区間の一番急な坂の段を超えない。近い点どうしの間は、標高の端数だけで急に見えるため。
 */
function elevationShape(segment: SectionFacts): { points: string[]; slopes: readonly SlopeShape[] } | null {
  const meters = segment.point_distances_m;
  const coordinates = segment.geometry?.coordinates ?? [];
  if (meters === null || coordinates.length < 2 || coordinates.some((point) => point.length < 3)) return null;
  const heights = coordinates.map((point) => point[2]);
  const low = Math.min(...heights);
  // 平らな区間を画面いっぱいの坂に見せないよう、縦の幅は最低でも20mを取る。
  const span = Math.max(Math.max(...heights) - low, 20);
  // 点ごとの道のりはルートの始まりからなので、区間の始まりを左端にする。
  const start = meters[0];
  const length = meters[meters.length - 1] - start || 1;
  const points = heights.map((height, i) => {
    const x = ((meters[i] - start) / length) * SPARK_WIDTH;
    const y = SPARK_HEIGHT - 2 - ((height - low) / span) * (SPARK_HEIGHT - 4);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const highest = slopeLevel(segment.sustained_gradient_percent ?? 0);
  const slopes: SlopeShape[] = [];
  let before = 0;
  for (let i = 1; i < points.length; i += 1) {
    const run = meters[i] - meters[i - 1];
    const level = run > 0 ? Math.min(slopeLevel(((heights[i] - heights[i - 1]) / run) * 100), highest) : 0;
    if (level > 0 && level === before) slopes[slopes.length - 1].points.push(points[i]);
    else if (level > 0) slopes.push({ level, points: [points[i - 1], points[i]] });
    before = level;
  }
  return { points, slopes };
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

/** 道の並びに自転車に効く規制を1件1行の種類と効く時で並べる。並びと番号は`lib/regulationRows.ts: regulationRows`で、
 * 番号は地図の番号の印と同じ（向きは印が示す）。ルートが従わない参考の行だけに札を付け、札の意味は右上の ⓘ に置く。 */
function RegulationTab({ segment }: { segment: SectionFacts }) {
  const t = useTranslations("route.segment");
  const tCommon = useTranslations("common");
  const rows = useMemo(() => regulationRows(segment.regulations), [segment.regulations]);
  const rest = segment.regulations.length - rows.length;
  if (rows.length === 0) return <p className="text-muted">{t("regulationNone")}</p>;
  return (
    <div className="flex items-start gap-1.5">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <dl className="m-0 grid grid-cols-[auto_auto_minmax(0,1fr)] items-start gap-x-2 gap-y-1">
          {rows.map(({ row, number }) => (
            <div key={`${row.label}\n${row.when}\n${row.place}\n${row.followed}\n${number}`} className="contents">
              {number === null ? <span className="size-5" aria-hidden="true" /> : <PopupMarkNumber number={number} />}
              <dt className="flex items-center gap-1 font-bold whitespace-nowrap">
                {row.label}
                {!row.followed && <Badge>{t("regulationReference")}</Badge>}
              </dt>
              <dd className="m-0">{row.when}</dd>
            </div>
          ))}
        </dl>
        {rest > 0 && <p className="text-muted">{t("regulationRest", { count: rest })}</p>}
      </div>
      {rows.some(({ row }) => !row.followed) && (
        <InfoPopover triggerAriaLabel={tCommon("infoOf", { name: t("regulationReference") })}>
          {t("regulationReferenceNotice")}
        </InfoPopover>
      )}
    </div>
  );
}

/** 線の点`points`の下から絵の下端までの面の点。 */
function areaUnder(points: readonly string[]): string {
  const xOf = (point: string) => point.split(",")[0];
  return `${xOf(points[0])},${SPARK_HEIGHT} ${points.join(" ")} ${xOf(points[points.length - 1])},${SPARK_HEIGHT}`;
}

function ElevationTab({ segment, signed }: { segment: SectionFacts; signed: boolean }) {
  const t = useTranslations("route.segment");
  const mean = segment.average_gradient_percent;
  const shape = elevationShape(segment);
  const slopeColor = costAxisColor(useCostAxisCatalog(), vocabulary.climbAxisId);
  if (mean === null) return <p className="text-muted">{t("slopeUnknown")}</p>;
  return (
    <div className="flex flex-col gap-1">
      {shape !== null && (
        <svg aria-hidden="true" width={SPARK_WIDTH} height={SPARK_HEIGHT} className="text-muted-strong">
          <polygon points={areaUnder(shape.points)} className="fill-surface-hover" />
          {shape.slopes.map(({ level, points }, index) => (
            // 短い坂も見えるよう、面の縁も同じ色で描く。
            <polygon
              key={index}
              data-slope-level={level}
              points={areaUnder(points)}
              fill={slopeColor}
              stroke={slopeColor}
              strokeWidth={1}
              opacity={levelShade(level, SLOPE_STEPS.length + 1) ?? 0}
            />
          ))}
          <polyline points={shape.points.join(" ")} fill="none" stroke="currentColor" strokeWidth={1.5} />
        </svg>
      )}
      {/* 平均は登って下る区間で打ち消し合うので、一番急な坂を目立たせる。 */}
      <span className={cn(textVariants({ variant: "hint" }), "inline-flex gap-2")}>
        <span>{t("mean", { grade: formatGrade(mean, signed) })}</span>
        {segment.sustained_gradient_percent !== null && (
          <span className="font-bold text-foreground">
            {t("max", { grade: formatGrade(segment.sustained_gradient_percent, signed) })}
          </span>
        )}
      </span>
    </div>
  );
}

/** 区間の負荷を、地図のルートの線と同じ1kmあたりの値と段の色で、大きい順に並べる。一番下の段の種類は、道を選ぶ判断を変えないので省く。 */
function BurdenTab({ segment, mapTheme }: { segment: RouteSegmentDetail; mapTheme: MapTheme }) {
  const t = useTranslations("route.segment");
  const catalog = useCostAxisCatalog();
  const { axes, axisColors } = catalog;
  // 軸の段が届くまでは、負荷が目立つかを言えない。
  if (!catalog.loaded) return <p className="text-muted">{pendingCatalogLabel(catalog)}</p>;
  const rows = axes
    .map((axis) => ({ axis, value: segment.lens_seconds_per_km?.[axis.axisId] ?? 0 }))
    .filter(({ axis, value }) => lensLevel(axis.lens.thresholds, value) > 0)
    .sort((a, b) => b.value - a.value);
  if (rows.length === 0) return <p className="text-muted">{t("burdenNone")}</p>;
  return (
    <ul className="flex flex-col gap-1">
      {rows.map(({ axis, value }) => (
        <li key={axis.axisId}>
          <div className="flex items-center gap-1">
            <span className="inline-flex w-4 justify-center">
              <AxisMark iconId={axis.iconId} color={axisColors[axis.axisId]} />
            </span>
            <span className="truncate">{axis.label}</span>
            <span className="ml-auto inline-flex items-center gap-1 pl-3 font-bold whitespace-nowrap">
              <Dot tone="none" style={{ backgroundColor: costLensColorOf(axis, mapTheme)(value) }} />
              {`${Math.round(value)}${LENS_SECONDS_UNIT}`}
            </span>
          </div>
          {axis.axisId === vocabulary.stoppingAxisId && segment.stops.length > 0 && (
            <ul className={cn(textVariants({ variant: "hint" }), "flex flex-wrap gap-x-2 pl-5")}>
              {segment.stops.map(({ label, count }) => (
                <li key={label} className="whitespace-nowrap">
                  {t("stopCount", { label, count })}
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

/** 選んだ区間の小窓。上の帯に到着予定、その下に「標高・負荷・道路・規制」のタブ。1つのタブは1つのことだけを1つの形で
 * 見せる（標高＝坂を塗った区間の標高の形、負荷＝地図の線と同じ1kmあたりの値と段の色、道路＝区分と占める長さ、規制＝区間にかかる警察の台帳の
 * 写しの規制の種類と効く時）。タブの中身の大きさは中身に合わせ、幅はタブの列が入る幅から小窓の幅の上限まで（超える文は折り返す）。
 * 選んだタブは端末に覚え、次に押した区間でも同じタブで開く。 */
export default function SegmentDetail({
  segment,
  layers,
  mapTheme,
  label,
  facts = [],
  children,
}: {
  /** ルートの区間か、地図で押した道の事実（届く前はnullで、上の帯だけを出す）。押した道はルートで決まるもの（到着予定・負荷・
   * 規制の見込み・走る向き）を持たないので、負荷のタブを出さず、勾配は向きを付けずに言う。 */
  segment: SectionFacts | RouteSegmentDetail | null;
  /** グラフに重ねられる層の全部（「道路」のタブは、グラフで選んでいるかによらず帯の層の全部から組む）。 */
  layers: readonly ProfileLayer[];
  /** 地図の地の色（負荷の段の色を、地図の線と同じにする）。 */
  mapTheme: MapTheme;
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
  const { tab: chosen, onTabChange } = useContext(PopupTab);
  const tab = (tabs as readonly string[]).includes(chosen) ? (chosen as SegmentTab) : "road";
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
      roads: rows.filter((row) => !row.surroundings).slice(0, POPUP_ROWS_MAX),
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
        <Tabs value={tab} onValueChange={onTabChange} className="w-max max-w-68 min-w-48">
          {/* 小窓の外枠（地図のボタンと同じ四角に近い角）に合わせ、帯と札の角も同じ小さな丸みにする。 */}
          <TabsList variant="segmented" aria-label={t("route.segment.tabs")} className="rounded-xs">
            {tabs.map((value) => (
              <TabsTrigger
                key={value}
                value={value}
                usage={
                  value === "elevation"
                    ? t("route.segment.tabUsage.elevation", {
                        slope: String(SLOPE_STEPS[0]),
                        steep: String(SLOPE_STEPS[1]),
                      })
                    : t(`route.segment.tabUsage.${value}`)
                }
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
                <BurdenTab segment={route} mapTheme={mapTheme} />
              </TabsContent>
            )}
            <TabsContent value={REGULATION_TAB}>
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
