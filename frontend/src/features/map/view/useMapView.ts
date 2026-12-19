"use client";

/** 地図の見え方（どのレイヤーを出すか・レンズ・凡例で隠した行）の状態と、そこから導く
 * 地図への値・操作部品への値。
 *
 * 画面から受け取るのはルートの文脈・走行条件・利用者の値だけで、レンズやレイヤーの種類を知らない。画面の設定・費用の
 * 軸の一覧は共有の源泉から読む。
 */
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useState, type ComponentProps } from "react";

import type LensControl from "@/features/map/LensControl/LensControl";
import {
  INITIAL_LAYER_VISIBILITY,
  tileZoomTooWideLayerIds,
  type LayerDataStatusByLayer,
  type MapLayerVisibility,
} from "@/features/map/layers/mapLayers";
import { viewportCenter, type MapViewport } from "@/features/map/view/mapLook";
import type { ZoomFocus } from "@/features/map/MapView/mapCamera";
import type MapOverlayControls from "@/features/map/MapOverlayControls/MapOverlayControls";
import type { MapOverlayTab, RoadColoring } from "@/features/map/MapOverlayControls/MapOverlayControls";
import { isLegendFiltered } from "@/features/map/MapOverlayControls/OverlayLayerRow";
import { mapDisplay } from "@/types/generated/mapDisplay";
import { useClientConfig } from "@/hooks/useClientConfig";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { useDynamicWeatherLayers } from "@/features/map/useDynamicWeatherLayers";
import { useStoredState } from "@/hooks/useStoredState";
import type { Coordinates, RoadAvoidanceOverride } from "@/types/route";
import {
  avoidanceChoiceOf,
  avoidanceLevelOf,
  classAvoidanceOf,
  levelPaintOf,
  type AvoidanceRow,
} from "@/lib/roadAvoidance";
import { FOOTPATH } from "@/features/map/scene/groups/footpaths";
import { removeStoredValue } from "@/lib/safeStorage";
import type { MapTheme } from "@/lib/mapTheme";
import type { RideConditions } from "@/features/map/regionApi";
import { useTimeFrames } from "@/features/map/useTimeFrames";
import { snapDeg } from "@/lib/cardinalLabel";
import type { WayValueCondition } from "@/lib/mapDisplay/mapLens";
import { useMapCatalog } from "@/features/map/useMapCatalog";
import { initiallyHiddenLegendKeys } from "@/features/map/scene/legends";
import { WAY_BEARING_STEP_DEG } from "@/features/map/mapHeading";

import { hiddenAfterLevelCheck, levelChecksOf } from "./avoidanceLevelChecks";
import { hiddenKeysOf, toggleHiddenKey, withHiddenKeys } from "./legendFilters";
import type { HiddenLegendKeys, MapLook } from "./mapLook";
import { overlayChips } from "./overlayChips";
import { useLensControl } from "./useLensControl";
import type { CostPreference } from "@/types/route";
import { useHazardRanges } from "@/features/map/useHazardRanges";
import { DISASTER_LAYER_ID } from "@/features/map/layers/dynamicWeather";

/** 凡例のチェックを地図の絞り込みへ反映するまでの遅れ。連続で何行も外す操作を、描き直し
 * 1回へまとめる（チェックの見た目は即座に変わる）。 */
const LEGEND_FILTER_DEBOUNCE_MS = 400;

const NO_STORED_VALUES = {};
interface MapViewInputs {
  /** 選択中の候補の区間まで確定しているか（ルート確定後）。 */
  hasDetail: boolean;
  /** 出発時刻と巡航速度。専用配信軸の値と気象レイヤーの表示時刻がこれに従う。 */
  ride: { at: Date; speedKmh: number };
  /** 走行中に道の値を求める向きと、巡航速度の代わりに使う速さ。走っていなければnull。 */
  riding: { bearingDeg: number; speedKmh: number } | null;
  /** 刻みへ丸めた現在時刻（`useDepartureTime`）。 */
  now: Date;
  /** 費用のレンズを塗る利用者のつまみと倍率（生成の要求へ送る形）。ルートを出している間はそのルートを生成したときの値、
   * 無ければ今の設定——ルートの線と周りの道を同じ量で塗る。 */
  costPreference: CostPreference;
  /** 道路タブの今の避け方（選んだ避け方だけ。選んでいない行は既定の避け方）。道路の色を避け方ごとにしている間、出している道の
   * 層の道にその避け方を塗る。 */
  roadAvoidance: RoadAvoidanceOverride;
  /** ルート設定の道路タブを開く（項目のタブの「避け方を変える」）。 */
  onOpenRoadTab: () => void;
  /** ルート設定の道路タブを出しているか。道路タブの「地図に表示」は、出している間だけ効く。 */
  roadTabShown: boolean;
}

interface MapViewState {
  look: MapLook;
  lensControl: ComponentProps<typeof LensControl>;
  overlayControls: ComponentProps<typeof MapOverlayControls>;
  /** 周りの道を塗っているレンズが使う走る条件（向き・速さ・出発時刻）。地図の右の列の、その条件のボタンに印を付ける。 */
  lensConditions: readonly WayValueCondition[];
  /** 押した人の地図だけを、スタイルから取り直して組み直す。 */
  redrawMap: () => void;
  /** 道路タブの「地図に表示」。押している間は、保存した地図の設定を変えずに道路の色を避け方ごとにし（避け方の層を1つも出して
   * いなければ、塗る行のある層も出す）、道路タブを閉じると外れる。 */
  roadsOnMap: { pressed: boolean; onPressedChange: (pressed: boolean) => void };
  /** 拡大の印を押したときに地図を寄せる拡大率。まだ押していなければnull。 */
  zoomFocus: ZoomFocus | null;
  /** 地図の見えている範囲の真ん中。地図がまだ範囲を知らせていなければnull。 */
  center: Coordinates | null;
  /** 地図が今映している範囲。地図がまだ範囲を知らせていなければnull。 */
  viewport: MapViewport | null;
  /** 地図が今当てている向き（北から時計回りの度）。地図がまだ範囲を知らせていなければ0（北が上）。 */
  bearing: number;
  /** 地図の道の値を取る走る条件。道を押したときの内訳にも同じ値を使う。 */
  wayConditions: RideConditions;
  /** 費用のレンズを塗っている利用者の値（入力の`costPreference`）。道を押したときの費用のレンズの値にも同じ値を渡す。 */
  costPreference: CostPreference;
}

/** 使わなくなった保存値。道路タブにあった「地図に表示」と、地図の「避ける道」のタブでチェックした行（どちらも項目のタブの
 * 道路の色の切り替えへ移した）。 */
const RETIRED_STORAGE_KEYS = ["ridecompass:road-tab-on-map", "ridecompass:avoidance-shown-rows"];

export function useMapView({
  hasDetail,
  ride,
  riding,
  now,
  costPreference,
  roadAvoidance,
  onOpenRoadTab,
  roadTabShown,
}: MapViewInputs): MapViewState {
  const config = useClientConfig();
  const t = useTranslations("map");
  // 暗い地図は利用者がメニューで選ぶ（いつ暗くするかを自動では決めない）。
  const [mapTheme, setMapTheme] = useStoredState<MapTheme>("ridecompass:map-theme", t("stored.theme"), "light");
  const mapCatalog = useMapCatalog(mapTheme);
  // 保存するのは触った層の真偽だけで、触っていない層は宣言の「最初に出すか」に従う（保存値を宣言の上に重ねる）。
  const [storedVisibility, setLayerVisibility] = useStoredState<MapLayerVisibility>(
    "ridecompass:layer-visibility",
    t("overlay.listName"),
    NO_STORED_VALUES,
  );
  const shownLayers = useMemo(() => ({ ...INITIAL_LAYER_VISIBILITY, ...storedVisibility }), [storedVisibility]);
  // 道路タブの「地図に表示」を押しているか。端末に覚えず、道路タブを閉じたら外す。
  const [roadsOnMap, setRoadsOnMap] = useState(false);
  if (roadsOnMap && !roadTabShown) setRoadsOnMap(false);
  const avoidance = config.roadClasses.avoidance;
  // 避け方の行を持つ道の層（道路の色の切り替えが効く層）。
  const avoidanceLayerIds = useMemo(
    () =>
      mapCatalog.roadLayers.map((layer) => layer.id).filter((id) => avoidance.rows.some((row) => row.section === id)),
    [mapCatalog.roadLayers, avoidance.rows],
  );
  // 「地図に表示」を押している間、避け方の層を1つも出していなければ、指定のある段（色を持つ段）の行のある層を出す（出さないと何も
  // 塗られない）。出すのは地図だけで、保存した層の表示は変えない。
  const layerVisibility = useMemo(() => {
    if (!roadsOnMap || avoidanceLayerIds.some((id) => shownLayers[id] === true)) return shownLayers;
    const designated = new Set(avoidance.levels.filter(({ color }) => color !== null).map(({ key }) => key));
    const painted = avoidanceLayerIds.filter((id) =>
      avoidance.rows.some((row) => row.section === id && designated.has(avoidanceLevelOf(row, roadAvoidance))),
    );
    return { ...shownLayers, ...Object.fromEntries(painted.map((id) => [id, true])) };
  }, [roadsOnMap, avoidanceLayerIds, shownLayers, avoidance, roadAvoidance]);
  const [keepSurroundings, setKeepSurroundings] = useStoredState(
    "ridecompass:route-keep-surroundings",
    t("stored.keepSurroundings"),
    false,
  );
  const [storedHidden, setStoredHidden] = useStoredState<HiddenLegendKeys>(
    "ridecompass:hidden-legend-keys",
    t("stored.hiddenLegendKeys"),
    NO_STORED_VALUES,
  );
  // 保存値を最初に隠す行の上に重ねる（保存値に無い鍵は最初に隠す行のまま）。最初に隠す行は画面の設定が届いてから
  // 決まるので、保存値を読む時点ではなく使う時点で重ねる。
  const initialHidden = useMemo(() => initiallyHiddenLegendKeys(mapCatalog.roadLayers), [mapCatalog.roadLayers]);
  const hidden = useMemo(() => ({ ...initialHidden, ...storedHidden }), [initialHidden, storedHidden]);
  const setHidden = (update: (current: HiddenLegendKeys) => HiddenLegendKeys) =>
    setStoredHidden((prev) => update({ ...initialHidden, ...prev }));
  const [viewport, setViewport] = useState<MapViewport | null>(null);
  const [mapLayerStatus, setMapLayerStatus] = useState<LayerDataStatusByLayer>({});
  const [refreshToken, setRefreshToken] = useState(0);
  const center = useMemo<Coordinates | null>(() => viewport && viewportCenter(viewport), [viewport]);

  // チップ配下の名前付きソースの表示切替は、チップidを凡例の保存先の鍵にする（`scene/legends.ts`）。
  const hiddenWeatherSources = useMemo(
    () => Object.fromEntries(mapDisplay.weatherLayerGroups.map((group) => [group, hiddenKeysOf(hidden, group)])),
    [hidden],
  );
  const weather = useDynamicWeatherLayers({
    visibility: layerVisibility,
    hiddenSources: hiddenWeatherSources,
    mapViewport: viewport,
    at: ride.at,
    now,
  });
  const hazardRanges = useHazardRanges(weather.dynamicWeather[DISASTER_LAYER_ID], viewport);
  // ルートを選んでいる間は、地図全体に出す設定のときだけ道に付く層（周りの道の塗り・点の層）を地図全体に出す。
  const surroundingsShown = !hasDetail || keepSurroundings;
  // 走る向きは走行中の進む向きだけ。ルートの前はどちら向きに走るか決まらないので渡さない（式の木はどの道も両向きのきつい方で
  // 塗る）。向きを段に丸めるのは、走行中の細かな向きの揺れのたびに式の木を解き直さないため。式の木と道の窓は同じ丸めた向きで
  // 値を求める。
  const bearingDeg = riding === null ? null : snapDeg(riding.bearingDeg, WAY_BEARING_STEP_DEG);
  const speedKmh = riding?.speedKmh ?? ride.speedKmh;
  const frames = useTimeFrames(ride.at);
  const { lens, totalCounted, lensTileUrl, wayConditions, lensConditions, control } = useLensControl({
    hasDetail,
    costPreference,
    surroundingsShown,
    mapCatalog,
    frames,
    bearingDeg,
    speedKmh,
    mapLayerStatus,
  });
  // 拡大の印を押したときに地図を寄せる拡大率。押すたびに新しい組にして、同じ拡大率でも寄せ直す。
  const [zoomFocus, setZoomFocus] = useState<ZoomFocus | null>(null);
  const zoomTo = (zoom: number | undefined) => {
    if (zoom !== undefined) setZoomFocus({ zoom });
  };
  const debouncedHidden = useDebouncedValue(hidden, LEGEND_FILTER_DEBOUNCE_MS);
  // 道路の色を避け方ごとにしているか。している間は、出している道の層の道（凡例で隠した行を除く）を道路タブの避け方の色で塗る。
  const [roadColoring, setRoadColoring] = useStoredState<RoadColoring>(
    "ridecompass:road-coloring",
    t("stored.roadColoring"),
    "class",
  );
  const byAvoidance = roadColoring === "avoidance" || roadsOnMap;
  useEffect(() => RETIRED_STORAGE_KEYS.forEach(removeStoredValue), []);
  const avoidanceChoice = useMemo(() => {
    // 道の線の層の行は、その層を出していて凡例で隠していない間に塗る。
    const roadLayerIds = new Set(mapCatalog.roadLayers.map((layer) => layer.id));
    const shownInLayer = (row: AvoidanceRow) =>
      byAvoidance &&
      roadLayerIds.has(row.heading) &&
      layerVisibility[row.heading] === true &&
      !hiddenKeysOf(debouncedHidden, row.heading).includes(row.class_key);
    // 道の線の層に無い行（いつも通れない道）は、区分を塗っている層が1つでもある間、どの区分の道でも塗る（意味は自転車の通行規制の
    // 縞が示すので、道の凡例には並べない）。
    const painting = avoidance.rows.some((row) => shownInLayer(row));
    return avoidanceChoiceOf(avoidance, roadAvoidance, mapTheme, (row) =>
      roadLayerIds.has(row.heading) ? shownInLayer(row) : painting,
    );
  }, [avoidance, roadAvoidance, mapTheme, byAvoidance, layerVisibility, debouncedHidden, mapCatalog.roadLayers]);
  const roadAvoidanceShown = avoidanceChoice.rows.some((row) => row.shown);
  const footpathAvoidance = useMemo(
    () => (byAvoidance ? (levelPaintOf(avoidance, FOOTPATH.avoidanceLevel, mapTheme) ?? null) : null),
    [byAvoidance, avoidance, mapTheme],
  );
  // 一覧の開け閉めと、開いていたタブ。タブは一覧を閉じても覚えておく（走行中に地図の色を切り替え直すときに、タブを押し直さない）。
  const [overlayOpen, setOverlayOpen] = useState(false);
  const [overlayTab, setOverlayTab] = useState<MapOverlayTab>("layers");
  // 式の木の条件の名前（`bearing_deg`・`speed_kmh`）で地図へ渡す。向きが無い・速度が数でない間は値の無いことにする。
  const formulaConditions = useMemo(
    () => ({
      ...(bearingDeg !== null ? { bearing_deg: bearingDeg } : {}),
      ...(Number.isFinite(speedKmh) ? { speed_kmh: speedKmh } : {}),
    }),
    [bearingDeg, speedKmh],
  );

  // MapViewはこの参照が変わるたびに地図の中身を組み直すため、中身が変わったときだけ作る。
  const look = useMemo<MapLook>(
    () => ({
      layerVisibility,
      dynamicWeather: weather.dynamicWeather,
      hazardRanges,
      lens,
      costsCounted: totalCounted,
      surroundingsShown,
      roadAvoidance: avoidanceChoice,
      roadColorByAvoidance: byAvoidance,
      roadAvoidanceShown,
      footpathAvoidance,
      lensTileUrl,
      wayConditions: formulaConditions,
      roadSurfaceFrame: frames.roadSurface,
      hiddenLegendKeys: debouncedHidden,
      refreshToken,
      mapTheme,
      onViewportChange: setViewport,
      onLayerDataStatusChange: setMapLayerStatus,
    }),
    [
      layerVisibility,
      weather.dynamicWeather,
      hazardRanges,
      lens,
      totalCounted,
      surroundingsShown,
      avoidanceChoice,
      byAvoidance,
      roadAvoidanceShown,
      footpathAvoidance,
      lensTileUrl,
      formulaConditions,
      frames.roadSurface,
      debouncedHidden,
      refreshToken,
      mapTheme,
    ],
  );

  const chips = overlayChips({
    mapTheme,
    layers: mapCatalog.layers,
    roadLayers: mapCatalog.roadLayers,
    visibility: layerVisibility,
    hidden,
    dataStatus: { ...mapLayerStatus, ...weather.dynamicWeatherDataStatus },
    caveats: weather.dynamicWeatherNotices,
    zoomTooWideLayerIds: viewport ? tileZoomTooWideLayerIds(mapCatalog.layers, viewport.zoom) : [],
    ...(byAvoidance
      ? {
          avoidance: {
            classesOf: (layerId: string) => classAvoidanceOf(avoidance, roadAvoidance, mapTheme, layerId),
            footpath: footpathAvoidance,
          },
        }
      : {}),
  });
  // 一覧で層を出し入れしたら、「地図に表示」を外して一覧の設定を効かせる（外さないと、地図にだけ出した層を一覧で隠せない）。
  const setShownLayers = (update: (prev: MapLayerVisibility) => MapLayerVisibility) => {
    setLayerVisibility(update);
    setRoadsOnMap(false);
  };
  const setShown = (id: string, on: boolean) => setShownLayers((prev) => ({ ...prev, [id]: on }));
  // 凡例に出ていない行の鍵（道路の色を避け方ごとにしている間の区分の外の行等）は、凡例でまとめて切り替えても残す。
  const setHiddenFor = (key: string, keys: readonly string[]) => {
    const listed = new Set(
      chips
        .flatMap((chip) => (chip.legendDetails ?? []).filter((axis) => axis.axisId === key))
        .flatMap((axis) => axis.legend.map((entry) => entry.key)),
    );
    setHidden((prev) =>
      withHiddenKeys(prev, key, [...hiddenKeysOf(prev, key).filter((rowKey) => !listed.has(rowKey)), ...keys]),
    );
  };
  const toggleHiddenFor = (key: string, rowKey: string) => setHidden((prev) => toggleHiddenKey(prev, key, rowKey));
  // 段ごとのチェックは、出している避け方の層の凡例の行をまとめて読み書きする。
  const shownAvoidanceLayerIds = avoidanceLayerIds.filter((id) => layerVisibility[id] === true);
  const levelChecks = levelChecksOf(avoidance, roadAvoidance, mapTheme, shownAvoidanceLayerIds, hidden);

  return {
    look,
    lensControl: control,
    overlayControls: {
      layers: chips,
      range: {
        routeOnly: !surroundingsShown,
        selectable: hasDetail,
        onChange: (routeOnly) => setKeepSurroundings(!routeOnly),
      },
      mapTheme: { value: mapTheme, onChange: setMapTheme },
      onToggle: setShown,
      onLegendEntryToggle: toggleHiddenFor,
      onLegendAxisSetHidden: setHiddenFor,
      onZoomToLayer: (id) => zoomTo(mapCatalog.layers.find((layer) => layer.id === id)?.minZoom),
      onHideAllLayers: () => {
        setShownLayers((prev) => ({
          ...prev,
          ...Object.fromEntries(chips.map((chip) => [chip.id, false])),
        }));
      },
      anyLegendHidden: chips.some(isLegendFiltered),
      // 最初に隠す行を持つ層も、空の並びで「出す」と覚える。
      onShowAllLegendRows: () => setHidden((prev) => Object.fromEntries(Object.keys(prev).map((key) => [key, []]))),
      open: overlayOpen,
      onOpenChange: setOverlayOpen,
      tab: overlayTab,
      onTabChange: setOverlayTab,
      roadColoring: {
        value: byAvoidance ? "avoidance" : "class",
        // 一覧で選んだ分け方は、「地図に表示」より先に効かせる。
        onChange: (coloring) => {
          setRoadColoring(coloring);
          setRoadsOnMap(false);
        },
        layerIds: avoidanceLayerIds,
        onOpenRoadTab: () => {
          setOverlayOpen(false);
          onOpenRoadTab();
        },
        levels: levelChecks.levels,
        allLevels: levelChecks.all,
        onLevelCheck: (level, on) =>
          setHidden((prev) => hiddenAfterLevelCheck(avoidance, roadAvoidance, shownAvoidanceLayerIds, prev, level, on)),
      },
    },
    lensConditions,
    redrawMap: () => setRefreshToken((token) => token + 1),
    roadsOnMap: { pressed: roadsOnMap, onPressedChange: setRoadsOnMap },
    zoomFocus,
    center,
    viewport,
    bearing: viewport?.bearing ?? 0,
    wayConditions,
    costPreference,
  };
}
