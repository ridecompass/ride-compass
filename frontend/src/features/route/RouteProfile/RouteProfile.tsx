"use client";

import { useTranslations } from "next-intl";
import { useMemo, useRef, useState } from "react";
import { useStoredState } from "@/hooks/useStoredState";

import { Checkbox } from "@/components/ui/Checkbox/Checkbox";
import { Dot } from "@/components/ui/Dot/Dot";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/Tabs/Tabs";
import { Badge } from "@/components/ui/Badge/Badge";
import { DisclosureMark } from "@/components/ui/icons/marks";
import { BurdenPaintIcon, LayersStackIcon } from "@/components/ui/icons/lucideIcons";
import { AxisMark } from "@/components/ui/icons/axisIconPalette";
import DifficultyProfile from "@/features/route/DifficultyProfile/DifficultyProfile";
import { profileBoxes } from "@/features/route/DifficultyProfile/profileGeometry";
import { PROFILE_FOOT_CONTROLS_CLASS } from "@/features/route/ProfileChart/ProfileChart";
import { useProfileScale } from "@/features/route/ProfileChart/profileScale";
import { cn } from "@/lib/cn";
import { factText, formatPenalty, penaltyRows, type PenaltyCatalog } from "@/lib/routePenalty";
import type {
  AxisFact,
  PenaltyBreakdown as PenaltyValues,
  RouteSegmentDetail,
  SelectedRouteSegment,
} from "@/types/route";
import { LENS_QUANTITY_LABEL } from "@/lib/mapDisplay/costLensPaint";

import LayerProfile, { type ShownLayers } from "./LayerProfile";
import { bandLegendRows, layerBand, layerLine, type BandLayer, type LineLayer } from "./profileLayers";
import ProfileLayerPicker, { ProfilePickerButton } from "./ProfileLayerPicker";
import { SectionOnMapButton, type SectionOnMap } from "@/features/route/SegmentDetail/SegmentDetail";

import { useChosenProfileLayers, type ProfileLayerSelection } from "./useProfileLayers";

const PROFILE_AXES_STORAGE_KEY = "ridecompass:profile-axes";
/** 選んでいない間に積む軸の数（このルートで負荷の大きい順）。全部を積むと色が混ざって、どの軸の負荷かが読めない。 */
const DEFAULT_SHOWN_AXES = 2;

interface RouteProfileProps {
  segments: readonly RouteSegmentDetail[];
  /** 負荷を下から積む費用の軸の並び（一覧の順）と色。 */
  catalog: PenaltyCatalog;
  /** ルート全体の代償の内訳と、軸ごとの事実（RouteCandidate.penalty・facts.axes）。積む負荷の一覧の行に出す。 */
  penalty: PenaltyValues;
  facts: Readonly<Record<string, AxisFact>>;
  /** 横軸の右端の距離。 */
  scaleKm: number;
  selected: SelectedRouteSegment | null;
  /** なぞる・押して離すと、その地点の区間を選ぶ。無ければ見るだけの図にする。 */
  onSelect?: (selection: SelectedRouteSegment | null) => void;
  /** 地点を選んでいる間に右上に出す「区間を地図に表示」。無ければ出さない。 */
  segmentOnMap?: SectionOnMap;
  /** 走行中の現在地のルートの上の距離。 */
  progressKm?: number | null;
  /** 置いた経由地を通る所のルートの上の距離（置いた順）。 */
  waypointKms: readonly number[];
  /** ルートの上の距離を通る見込みの時刻（ms）を返す関数。あれば経由地の印に着く時刻を添える。 */
  arrivalClock: ((km: number) => number) | null;
  /** グラフに出す情報の選択（結果と走行中の図で1つを共有する）。 */
  layers: ProfileLayerSelection;
  /** 走行中の地図の下の図。目盛り・図の下の文字を大きくし、「重ねる情報」の図に値の目盛りを出す。 */
  riding?: boolean;
}

/** 道のりのグラフ。地図の2つの入口と同じ絵のタブで、「負荷の色分け」は区間の1kmあたりの負荷を、「重ねる情報」は選んだ情報（標高の折れ線・道の区分の帯等）を、
 * 同じ横軸で出す。選んだ地点の中身は地図の区間の小窓が出す。 */
export default function RouteProfile({
  segments,
  catalog,
  penalty,
  facts,
  scaleKm,
  selected,
  onSelect,
  segmentOnMap,
  progressKm = null,
  waypointKms,
  arrivalClock,
  layers,
  riding = false,
}: RouteProfileProps) {
  const t = useTranslations("common");
  const tp = useTranslations("route.profile");
  const [tab, setTab] = useState("lens");
  const [openList, setOpenList] = useState<string | null>(null);
  const { axes } = catalog;
  const axisOrder = useMemo(() => axes.map((axis) => axis.axisId), [axes]);
  const scale = useProfileScale(segments, scaleKm);
  // 選んでいない間に積む軸は、このルートで塗る区間のある軸から選ぶ。
  const paintedAxes = useMemo(() => {
    const byAxis = profileBoxes(scale.columns, axisOrder);
    return axes.filter((axis) => (byAxis.get(axis.axisId)?.length ?? 0) > 0);
  }, [scale, axes, axisOrder]);
  // 積む軸の選び（端末に覚える）。選んでいなければ（null）、このルートで負荷の大きい軸から積む。
  const [chosenAxes, setChosenAxes] = useStoredState<readonly string[] | null>(
    PROFILE_AXES_STORAGE_KEY,
    tp("lensPicker"),
    null,
  );
  const shownAxes = useMemo(() => {
    if (chosenAxes !== null) return chosenAxes;
    const seconds = new Map<string, number>();
    for (const { startKm, endKm, segment } of scale.columns) {
      for (const [axisId, perKm] of Object.entries(segment.lens_seconds_per_km ?? {})) {
        seconds.set(axisId, (seconds.get(axisId) ?? 0) + perKm * (endKm - startKm));
      }
    }
    return [...paintedAxes]
      .sort((a, b) => (seconds.get(b.axisId) ?? 0) - (seconds.get(a.axisId) ?? 0))
      .slice(0, DEFAULT_SHOWN_AXES)
      .map((axis) => axis.axisId);
  }, [chosenAxes, scale, paintedAxes]);
  const shownOrder = useMemo(() => axisOrder.filter((axisId) => shownAxes.includes(axisId)), [axisOrder, shownAxes]);
  const burdenRows = penaltyRows(penalty.axis_seconds, catalog);
  const { available, chosen } = useChosenProfileLayers(layers.ids);
  const shownLayers = useMemo(
    (): ShownLayers => ({
      lines: chosen
        .filter((layer): layer is LineLayer => layer.draw.kind === "line")
        .map((layer) => ({ layer, ...layerLine(scale.columns, layer) })),
      bands: chosen
        .filter((layer): layer is BandLayer => layer.draw.kind === "band")
        .map((layer) => ({ layer, pieces: layerBand(scale.columns, layer) })),
    }),
    [chosen, scale],
  );
  const waypoints = waypointKms.map((km) => ({
    km,
    arrivalAt: arrivalClock === null ? null : new Date(arrivalClock(km)),
  }));
  const lensRows = burdenRows.map((row) => {
    const on = shownAxes.includes(row.id);
    const fact = facts[row.id];
    return (
      <li key={row.id} data-usage={tp("lensRowUsage")}>
        {/* 1段目に印・名前・時間、2段目に名前の下へそろえて実際の値を置く（値の長い行でも名前と値を細い列に折らない）。 */}
        <label className="grid cursor-pointer grid-cols-[auto_auto_1fr_auto] items-center gap-x-1.5">
          <Checkbox
            checked={on}
            onCheckedChange={() => setChosenAxes(on ? shownAxes.filter((id) => id !== row.id) : [...shownAxes, row.id])}
            aria-label={row.label}
          />
          <AxisMark iconId={row.iconId} color={row.color} />
          <span>{row.label}</span>
          <span className="pl-2 whitespace-nowrap tabular-nums">{formatPenalty(row.seconds)}</span>
          {fact !== undefined && (
            <span className="text-hint col-span-2 col-start-3 text-muted-strong">{factText(fact, row.label)}</span>
          )}
        </label>
      </li>
    );
  });
  const layerRows = available.map((layer) => {
    const band = shownLayers.bands.find((shown) => shown.layer.id === layer.id);
    return (
      <li key={layer.id} data-usage={tp("layerRowUsage")}>
        <label className="flex cursor-pointer items-center gap-1.5">
          <Checkbox
            checked={layers.ids.includes(layer.id)}
            onCheckedChange={() => layers.toggle(layer.id)}
            aria-label={layer.label}
          />
          {layer.label}
        </label>
        {band !== undefined && band.pieces.length > 0 && (
          <ul
            aria-label={tp("legend", { layer: layer.label })}
            className="text-caption ml-6 flex flex-wrap gap-x-2 text-muted"
          >
            {bandLegendRows(band.layer, band.pieces).map((legend) => (
              <li key={legend.key} className="flex items-center gap-1">
                <Dot tone="none" style={{ backgroundColor: legend.color }} />
                <span>{legend.label}</span>
              </li>
            ))}
          </ul>
        )}
      </li>
    );
  });
  const lensGuide = <GuideText text={tp("lensGuideText", { quantity: LENS_QUANTITY_LABEL })} />;
  // 覚えた選択には今は無いレイヤも残るので、数は今重ねているものだけで数える。
  const layerCount = shownLayers.lines.length + shownLayers.bands.length;
  const sectionOnMap = selected !== null && segmentOnMap !== undefined && <SectionOnMapButton onMap={segmentOnMap} />;
  // 結果の図の切り替えは、地図のボタンと同じく押すと一覧も開く。開くのは選んでいる方を押したときだけで、選んでいない方は切り替えるだけ
  // （押し始めにタブが替わるので、押し始めのタブで決める）。
  const pressedTab = useRef(tab);
  const notePress = () => {
    pressedTab.current = tab;
  };
  const listOpening = (value: string) => ({
    open: openList === value,
    onOpenChange: (open: boolean) => setOpenList(open && pressedTab.current === value ? value : null),
  });
  const shownMark = (count: number, value: string) =>
    tab === value && (
      <>
        <DisclosureMark className="flex-none" />
        {count > 0 && (
          <Badge variant="count" aria-hidden="true" className="absolute -top-1.5 -right-1.5">
            {count}
          </Badge>
        )}
      </>
    );
  return (
    <Tabs value={tab} onValueChange={setTab} className="@container relative flex flex-col gap-1">
      {riding ? (
        // 走行中の図は名前の段を持たないので、切り替えと出す情報のボタンを図の右上に重ねる（低い高さで図を大きく見せる）。図の左上は値の目盛りに
        // 空けておく。重ねた部品の外では、図をなぞって地点を選べる。
        <div className="pointer-events-none absolute top-0.5 right-1 z-10 flex items-start gap-1 [&>*]:pointer-events-auto">
          <TabsList aria-label={tp("tabs")} variant="overlay">
            <TabsTrigger value="layer" aria-label={tp("layerPicker")} usage={tp("layerTabUsage")}>
              <LayersStackIcon />
              {tp("layerTab")}
            </TabsTrigger>
            <TabsTrigger
              value="lens"
              aria-label={t("burdenPaint")}
              usage={tp("lensTabUsage", { quantity: LENS_QUANTITY_LABEL })}
            >
              <BurdenPaintIcon />
              {t("burdenPaintShort")}
            </TabsTrigger>
          </TabsList>
          {tab === "lens" && (
            <ProfileLayerPicker
              title={tp("lensPicker")}
              guide={lensGuide}
              trigger={
                <ProfilePickerButton
                  title={tp("lensPicker")}
                  label={tp("lensPickerLabel")}
                  usage={tp("lensPickerUsage")}
                  count={shownOrder.length}
                />
              }
            >
              {lensRows}
            </ProfileLayerPicker>
          )}
          {tab === "layer" && (
            <ProfileLayerPicker
              title={tp("layerPicker")}
              trigger={
                <ProfilePickerButton
                  title={tp("layerPicker")}
                  label={tp("layerPickerLabel")}
                  usage={tp("layerPickerUsage")}
                  count={layerCount}
                />
              }
            >
              {layerRows}
            </ProfileLayerPicker>
          )}
          {/* 選んだ区間の値は地図の区間の小窓が出す。地図は選んでも動かないので、ここから寄せる（区間が地図の外なら目立たせる）。 */}
          {sectionOnMap}
        </div>
      ) : (
        <>
          {/* 切り替えは図の下の段の名前の右に置き、選んでいる方に一覧を開く印と図に出している数を付ける。 */}
          <TabsList
            aria-label={tp("tabs")}
            variant="float"
            className={cn("absolute right-1 z-10", PROFILE_FOOT_CONTROLS_CLASS)}
          >
            <ProfileLayerPicker
              title={tp("layerPicker")}
              {...listOpening("layer")}
              trigger={
                <TabsTrigger
                  value="layer"
                  aria-label={tp("layerPicker")}
                  usage={`${tp("layerTabUsage")}${tp("tabPickerUsage")}`}
                  onPointerDownCapture={notePress}
                  onKeyDownCapture={notePress}
                  className="text-caption h-8 w-11 flex-col gap-0.5 leading-none"
                >
                  <LayersStackIcon />
                  <span className="flex items-center">
                    {tp("layerPickerLabel")}
                    {shownMark(layerCount, "layer")}
                  </span>
                </TabsTrigger>
              }
            >
              {layerRows}
            </ProfileLayerPicker>
            <ProfileLayerPicker
              title={tp("lensPicker")}
              guide={lensGuide}
              {...listOpening("lens")}
              trigger={
                <TabsTrigger
                  value="lens"
                  aria-label={t("burdenPaint")}
                  usage={`${tp("lensTabUsage", { quantity: LENS_QUANTITY_LABEL })}${tp("tabPickerUsage")}`}
                  onPointerDownCapture={notePress}
                  onKeyDownCapture={notePress}
                  className="text-hint h-8 gap-1 px-2 whitespace-nowrap"
                >
                  <BurdenPaintIcon />
                  <span className="font-bold">{t("burdenPaintShort")}</span>
                  {shownMark(shownOrder.length, "lens")}
                </TabsTrigger>
              }
            >
              {lensRows}
            </ProfileLayerPicker>
          </TabsList>
          {sectionOnMap && <div className="absolute top-1 right-1 z-10">{sectionOnMap}</div>}
        </>
      )}
      <TabsContent value="lens" className="flex flex-col gap-1">
        <DifficultyProfile
          scale={scale}
          axisOrder={shownOrder}
          catalog={catalog}
          selected={selected}
          onSelect={onSelect}
          progressKm={progressKm}
          waypoints={waypoints}
          riding={riding}
        />
      </TabsContent>
      <TabsContent value="layer" className="flex flex-col gap-1">
        <LayerProfile
          scale={scale}
          shown={shownLayers}
          selected={selected}
          onSelect={onSelect}
          progressKm={progressKm}
          waypoints={waypoints}
          riding={riding}
        />
      </TabsContent>
    </Tabs>
  );
}
