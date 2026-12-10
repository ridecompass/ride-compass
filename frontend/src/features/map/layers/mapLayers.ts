// 地図レイヤーのカタログ。地図のチップとその▾パネルがこの並びを列挙して描く。種別・情報源・性質・既定の表示・名前・
// 説明は源泉（backendの`domain/map_display.py`と、道の線の層は画面の設定の`road_classes.map_layers`）が宣言し、ここは
// アイコンと表示専用の凡例（`layers/readOnlyLegends.ts`）だけを足す。
// 地図に描く宣言（`scene/groups/`、絞り込める凡例は`scene/legends.ts`）は別に要る——書き忘れるとチップはONになり
// 凡例も出るのに、地図には何も出ない。

import { mapDisplay } from "@/types/generated/mapDisplay";
import type { MapIconComponent } from "@/components/ui/icons/icons";
import { MAP_LAYER_ICONS, roadLayerIcon, type StaticMapLayerId } from "@/components/ui/icons/mapLayerIcons";
import type { MapCatalog } from "@/features/map/mapCatalog";
import { translate } from "@/i18n/config";
import { CLIENT_TUNING_IDS, clientTuningValue } from "@/lib/clientConfig";
import { READ_ONLY_LEGENDS, type ReadOnlyLegendBlock } from "./readOnlyLegends";
import { coverageYearsLabel, fillLayerText } from "./layerText";

/** 地図に載るものの名前。静的な一覧は源泉が持ち、道の線の層（鍵は層のデータが決める）とレンズの層は実行時に決まる。 */
export type MapLayerId = StaticMapLayerId | string;

// 地域に固定のレイヤーの中分類（▾パネルの見出し）。ルートは持たない。
export type MapLayerCategory = (typeof mapDisplay.layerCategories)[number]["key"];

export const MAP_LAYER_CATEGORY_ORDER: readonly MapLayerCategory[] = mapDisplay.layerCategories.map(
  (category) => category.key,
);

/** 生データか、複数の要因から計算した推定指標（合成）か、時刻で中身が変わるデータか。 */
type MapLayerDataNature = (typeof mapDisplay.layerDataNatures)[number];

/** そのレイヤーの絵がどこから来るか。取得状態はここから導く（同じタイルを読むレイヤーは同時に空・失敗になる）。
 * `ownFetch`はMapLibreのソースを経由せず自前で取るもので、取得状態はそのフェッチ自身が出す。 */
export type MapLayerDataSource = (typeof mapDisplay.layerDataSources)[number]["key"];

/** 地図のチップの最上位のグループ（何についての情報か。例: 道路・環境・スポット）。レンズの層はどれにも属さない。 */
export type MapOverlayGroup = (typeof mapDisplay.overlayGroups)[number]["key"];

/** 群ごとに、「地図に表示する情報」の一覧へ並びの先頭から最初に並べる項目の数。 */
export const MAP_OVERLAY_GROUP_INITIAL_ITEMS: Readonly<Record<string, number>> = Object.fromEntries(
  mapDisplay.overlayGroups.map((group) => [group.key, group.initialItems]),
);
/** チップの表示順。**源泉の並びがそのまま並び順**（画面は並べ替えない）。 */
export const MAP_OVERLAY_GROUP_ORDER: readonly MapOverlayGroup[] = mapDisplay.overlayGroups.map((group) => group.key);

/** 種別が属するグループ。種別を1つ足すときは源泉の側で所属も決まる。 */
const GROUP_BY_CATEGORY: Readonly<Record<string, MapOverlayGroup>> = Object.fromEntries(
  mapDisplay.layerCategories.map((category) => [category.key, category.group]),
);

/** レンズの層（道を1kmあたりの代償の秒で塗るもの）か。地図のチップに出さない。idの集合でなく記述子の印で決める。 */
export function isLensLayer(layer: MapLayerDescriptor): layer is LensLayerDescriptor {
  return layer.lensLayer === true;
}

/** チップが属するグループ。中分類だけで決めるので、レンズの層は渡さない——チップの一覧
 * （`features/map/view/overlayChips.ts: overlayChips`）が先に除く。 */
export function mapOverlayGroupFor(layer: { category?: MapLayerCategory }): MapOverlayGroup | undefined {
  if (layer.category === undefined) return undefined;
  return GROUP_BY_CATEGORY[layer.category];
}

/** チップに出るレイヤー。 */
export interface ChipLayerDescriptor {
  id: MapLayerId;
  label: string;
  icon: MapIconComponent;
  /** 省略できない（書き忘れたレイヤーは取得状態を持たず、チップの状態の印が出ない）。 */
  dataSource: MapLayerDataSource;
  /** ▾を開いたときの表示専用の凡例。無いレイヤーは絞り込める凡例か、画面の状態から組む凡例を持つ。 */
  readOnlyLegend?: readonly ReadOnlyLegendBlock[];
  lensLayer?: never;
  /** 中分類（グループの判定・グループ内の並び・小見出し）。ルートは持たない。 */
  category?: MapLayerCategory;
  dataNature?: MapLayerDataNature;
  /** 何が分かるかの短い説明（1文。句点は付かない）。チップのtitleと、ⓘの文の頭になる。 */
  description: string;
  /** ⓘで短い説明に続ける補足。 */
  panelHint?: string;
  /** このズーム未満では、配信元がタイルを配らないか、層が描かない（ONにしても何も出ない。チップに案内を出す）。 */
  minZoom?: number;
}

type LayerDeclaration = Pick<ChipLayerDescriptor, "dataSource" | "category" | "dataNature" | "minZoom">;

/** レンズの層。チップに出ない（表示はレンズの選択だけが決める）ので、名前・アイコン・説明を持たず、
 * 地図の組み立てが情報源を引くためのidと源泉の宣言だけを持つ。 */
interface LensLayerDescriptor extends LayerDeclaration {
  id: MapLayerId;
  lensId: string;
  lensLayer: true;
}

export type MapLayerDescriptor = ChipLayerDescriptor | LensLayerDescriptor;

/** 源泉が宣言する、描き方以外のもの（種別・情報源・性質）。最小ズームは、情報源が配る縮尺と層が描き始める縮尺の寄った方。 */
function declaredLayer(spec: {
  dataSource: MapLayerDataSource;
  category: MapLayerCategory | null;
  dataNature: MapLayerDataNature;
  drawMinZoom: number | null;
}): LayerDeclaration {
  const sourceMinZoom = mapDisplay.layerDataSources.find((source) => source.key === spec.dataSource)!.minZoom;
  const minZooms = [sourceMinZoom, spec.drawMinZoom].filter((zoom): zoom is number => zoom !== null);
  return {
    dataSource: spec.dataSource,
    category: spec.category ?? undefined,
    dataNature: spec.dataNature,
    minZoom: minZooms.length === 0 ? undefined : Math.max(...minZooms),
  };
}

/** レンズの層が描き始める縮尺（源泉の宣言。押した所の道と同じ縮尺）。 */
export const LENS_LAYER_MIN_ZOOM = declaredLayer(mapDisplay.axisLayers.dedicated).minZoom;
/** 道の線の層（道路タブの段も同じ路面タイルを塗る）が描き始める縮尺。 */
export const ROAD_LINE_MIN_ZOOM = declaredLayer(mapDisplay.axisLayers.road).minZoom;

/** レイヤーの一覧を組むのに要る項目。 */
type LayerCatalog = Pick<MapCatalog, "lenses" | "accidentYears" | "clientTuning" | "roadLayers">;

const CATEGORY_KEYS: ReadonlySet<string> = new Set(MAP_LAYER_CATEGORY_ORDER);

/** 層のデータが指す中分類。知らない鍵は中分類なし（どのグループにも入らず、チップに出ない）。 */
function knownCategory(key: string): MapLayerCategory | null {
  return CATEGORY_KEYS.has(key) ? (key as MapLayerCategory) : null;
}

export function buildMapLayers({
  lenses,
  accidentYears,
  clientTuning,
  roadLayers,
}: LayerCatalog): readonly MapLayerDescriptor[] {
  // 取れていないときは年に触れない（既定の年を出すと、それが正しいように見える）。
  const accidentCoverage = coverageYearsLabel(accidentYears);
  // 取れていないときは帯の幅に触れない（既定の幅を出すと、作り直しに使った幅と食い違いうる）。
  const landcoverRingOuterM = String(clientTuningValue({ clientTuning }, CLIENT_TUNING_IDS.landcoverRingOuterM) ?? "");
  const staticLayers = mapDisplay.layers.map((layer): ChipLayerDescriptor => {
    const slots = { accidentYears: accidentCoverage, landcoverRingOuterM };
    return {
      id: layer.id,
      label: layer.label,
      ...declaredLayer(layer),
      icon: MAP_LAYER_ICONS[layer.id],
      readOnlyLegend: READ_ONLY_LEGENDS[layer.id],
      description: fillLayerText(layer.description, slots),
      panelHint: layer.panelHint ? fillLayerText(layer.panelHint, slots) : undefined,
    };
  });
  const roadLayerChips = roadLayers.map((layer): ChipLayerDescriptor => ({
    id: layer.id,
    label: layer.label,
    ...declaredLayer({ ...mapDisplay.axisLayers.road, category: knownCategory(layer.category) }),
    icon: roadLayerIcon(layer.icon),
    description: layer.description.join(""),
    panelHint: layer.panel_hint.length > 0 ? layer.panel_hint : undefined,
  }));
  return [
    ...staticLayers,
    ...roadLayerChips,
    // レンズは費用の軸の一覧から作る。チップには出ないが、地図の組み立てが情報源をここから引く（無いと描く時点で落ちる）。
    ...lenses.map((lens): LensLayerDescriptor => ({
      id: lensMapLayerId(lens.lensId),
      lensId: lens.lensId,
      ...declaredLayer(mapDisplay.axisLayers.dedicated),
      lensLayer: true,
    })),
  ];
}

export type MapLayerVisibility = Record<MapLayerId, boolean>;

/** 利用者がまだ入り切りしていない層の表示（宣言の`initiallyShown`。道の線の層とレンズの層は最初は出さない）。 */
export const INITIAL_LAYER_VISIBILITY: MapLayerVisibility = Object.fromEntries(
  mapDisplay.layers.filter((layer) => layer.initiallyShown === true).map((layer) => [layer.id, true]),
);

/** チップ下に出す、ズーム不足の案内。 */
export const TILE_ZOOM_TOO_WIDE_NOTICE = translate("map.layerNotice.zoomTooWide");

/** 細い道を描かない引いた地図で、道の線の層と道路タブに出す案内。 */
export const THIN_ROADS_OMITTED_NOTICE = translate("map.layerNotice.thinRoadsOmitted");

/** そのズームでは描かれず、ONにしても何も出ないレイヤー。軸のレイヤーはチップが無く案内の出し先が無いので含めない。 */
export function tileZoomTooWideLayerIds(layers: readonly MapLayerDescriptor[], zoom: number): readonly MapLayerId[] {
  return layers
    .filter((layer) => !isLensLayer(layer) && layer.minZoom !== undefined && zoom < layer.minZoom)
    .map((layer) => layer.id);
}

/** 情報源`dataSource`の絵が、いまのズーム`zoom`で引いた地図で描かない区分の道を省いているか。`detailClassesMinZoom`は画面の設定の
 * `road_classes.detail_classes_min_zoom`（その道を描き始めるズーム。省く区分が無ければnull）。 */
export function omitsThinRoads(
  dataSource: MapLayerDataSource,
  zoom: number,
  detailClassesMinZoom: number | null,
): boolean {
  return (
    detailClassesMinZoom !== null &&
    zoom < detailClassesMinZoom &&
    mapDisplay.layerDataSources.find((source) => source.key === dataSource)!.leavesOutDetailClasses
  );
}

// レイヤーごとの取得の状態。正常なときはキー自体を持たない。
export type LayerDataStatus = "loading" | "empty" | "error";
export type LayerDataStatusByLayer = Partial<Record<MapLayerId, LayerDataStatus>>;

export const LAYER_DATA_STATUS_LABELS: Record<LayerDataStatus, string> = {
  loading: translate("map.layerStatus.loading"),
  empty: translate("map.layerStatus.empty"),
  error: translate("map.layerStatus.error"),
};

/** 開いたパネルへ文として出す状態。待ちは絞り込み・ON/OFFの取り直しのたびに一瞬出ては消え、パネルの中身を
 * 揺らすため文にせず、ドットだけで示す。 */
export function layerDataStatusNotice(status: LayerDataStatus | undefined): string | null {
  return status && status !== "loading" ? LAYER_DATA_STATUS_LABELS[status] : null;
}

/** 自前で取るレイヤーの取得の状態（失敗 > 読み込み中 > 取れたが値なし）。まだ一度も取れていない間を「値なし」にしない
 * （有効にした直後や、取得がそもそも走っていない状態が「データが無い」と読めてしまう）。 */
export function deriveFetchLayerStatus(
  loading: boolean,
  error: string | null,
  hasPayload: boolean,
  hasFetched: boolean,
): LayerDataStatus | undefined {
  if (error) return "error";
  if (loading) return "loading";
  if (!hasFetched) return undefined;
  if (!hasPayload) return "empty";
  return undefined;
}

export function lensMapLayerId(lensId: string): MapLayerId {
  return `${lensId}Lens`;
}
