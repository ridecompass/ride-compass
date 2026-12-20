/** MapLibreの地図インスタンスに対する、どのレイヤーからも使う低水準の操作。 */
import type {
  ErrorEvent as MapLibreErrorEvent,
  ExpressionSpecification,
  FilterSpecification,
  LayerSpecification,
  Map as MapLibreMap,
  StyleSpecification,
} from "maplibre-gl";
import { hasBaseMapLoaded, hasBaseMapStyle } from "@/components/BaseMap/baseMapStage";
import { themedPaint } from "@/features/map/basemapTheme";
import { mergeRoadLines } from "@/features/map/layers/basemapRoadLines";
import { debugLog } from "@/lib/debugLog";
import { semanticColorsOn, type MapTheme } from "@/lib/mapTheme";
import { mapDisplay } from "@/types/generated/mapDisplay";
import palette from "@/types/generated/palette.json";

/** 「面で塗る」レイヤー種。地図の一区画を色で覆い、下にあるものを隠す描き方をまとめて指す
 * （残りのline/symbol/circle/heatmapは線・記号として、面の上に乗って読まれる側）。 */
const AREA_LAYER_TYPES: ReadonlySet<string> = new Set(["background", "raster", "fill", "fill-extrusion", "hillshade"]);

/** 基礎地図のベクタタイルが道路網を収めているレイヤー名（OpenMapTilesスキーマ。
 * 基礎地図はこのスキーマのタイルを配る）。スタイルの並び順やレイヤーidと違い、
 * これはスキーマが公開している語彙で、配色や見せ方を変えても名前は変わらない。 */
const ROAD_NETWORK_SOURCE_LAYER = "transportation";

/** 面で塗るレイヤーを差し込む位置（このidのレイヤーの直前＝下へ入る）。基礎地図が道路網
 * （`source-layer`が`transportation`）を描き始める最初のレイヤーを返す。面はその下、つまり
 * 土地の塗り（公園・土地利用・水面・建物）の上・道路と地名の下に入る。
 *
 * **並び順から導いてはいけない**。基礎地図は面と線を交互に描き、道路網より後ろにも面を置く
 * （libertyでは建物のfill/fill-extrusionが道路・橋のレイヤーより後ろ）。「最後に面を描いた
 * レイヤーの次」を採ると位置が道路の後ろまで下がり、面が道路を覆ったまま残る。道路網より後ろの面は
 * `basemapAreaLayersAfter`が前へ動かす。
 *
 * 道路網を持たないスタイルでは-1（差し込み先が無く最前面になる）。 */
function areaLayerAnchorIndex(layers: readonly { id: string; "source-layer"?: string }[]): number {
  return layers.findIndex((layer) => layer["source-layer"] === ROAD_NETWORK_SOURCE_LAYER);
}

/** 差し込み位置より後ろにある面レイヤーのid（追加順のまま）。基礎地図が道路より後ろに置いて
 * いる面（建物）を指す。 */
function basemapAreaLayersAfter(layers: readonly { id: string; type: string }[], anchorIndex: number): string[] {
  return layers
    .slice(anchorIndex + 1)
    .filter((layer) => AREA_LAYER_TYPES.has(layer.type))
    .map((layer) => layer.id);
}

/** 基礎地図（liberty）の細い道の縁取りの層のid。libertyは引いた縮尺の細い道を縁取りの線だけで描き、その薄い灰は
 * 雨・標高の面を重ねた地と同じ明るさになって道の並びが消えるので、`prepareBasemap`が源泉の濃い灰へ描き替える。
 * 配信元のスタイルの層のidで、スキーマの語彙ではない（スタイルが層を改名すると黙って当たらなくなる）。 */
const MINOR_ROAD_CASING_LAYER_ID = /^(road|bridge|tunnel)_(minor|street|service_track|path_pedestrian)_casing$/;

/** 基礎地図（liberty）の、地上の歩く道（`class`が`path`・`pedestrian`）の線の層のid。階段もこの層が白い破線で描き、ふつうの歩道と
 * 見分けられないので、`prepareBasemap`がこの層の直後に階段を描き直す層（`BASEMAP_STEPS_LAYER_ID`）を足す。配信元のスタイルの層のidで、
 * スキーマの語彙ではない（スタイルが層を改名すると黙って当たらなくなる）。 */
const PATH_LAYER_ID = "road_path_pedestrian";

/** 基礎地図の階段（OpenMapTilesのスキーマの`transportation`の`subclass`が`steps`。道路網に入れてルートに使う階段を含む）を、
 * 歩行者用の道の層の階段（生成物の`mapDisplay.footpath.kinds.steps`）と同じ形で描く層。 */
export const BASEMAP_STEPS_LAYER_ID = "rc-basemap-steps";
const STEPS = mapDisplay.footpath.kinds.steps;

function stepsColor(theme: MapTheme): string {
  return semanticColorsOn(theme)[mapDisplay.footpath.color];
}

/** 基礎地図のベクタタイルが店・施設の点を収めているレイヤー名（OpenMapTilesスキーマ）。 */
const POI_SOURCE_LAYER = "poi";

/** 基礎地図の店・施設の種類（OpenMapTilesのスキーマの`poi`の値）。`class`はスキーマが束ねた種類（束ねる先の無い値は
 * `subclass`と同じ値）で、`class`が粗すぎる種類だけ`subclass`（元のOSMのタグの値）で名指す。 */
export type BasemapPoiKinds = { readonly class: readonly string[]; readonly subclass: readonly string[] };

export const NO_BASEMAP_POI_KINDS: BasemapPoiKinds = { class: [], subclass: [] };

/** 基礎地図の店・施設を描くレイヤーのうち、`kinds`の種類だけを描かないようにする。種類が空なら配信元の絞りへ戻す。
 * 何を隠すかは呼ぶ側が決める（このアプリの点の層が、同じ種類を出している間だけ隠す）。`prepareBasemap`が記録した
 * 配信元の絞りへ足すので、何度当てても絞りを重ねない。基礎地図の絞りは式の形（libertyはそう書いている）を前提にする
 * ——旧い形の絞りと式は1つの`all`に混ぜられない。 */
export function hideBasemapPois(map: MapLibreMap, kinds: BasemapPoiKinds): void {
  const tagged = tagOf(map);
  const original = tagged.__rcBasemapPoiFilters;
  if (original === undefined) return;
  const notHidden: ExpressionSpecification | null =
    kinds.class.length === 0 && kinds.subclass.length === 0
      ? null
      : [
          "!",
          [
            "any",
            ["in", ["get", "class"], ["literal", kinds.class]],
            ["in", ["get", "subclass"], ["literal", kinds.subclass]],
          ],
        ];
  for (const [layerId, filter] of original) {
    if (notHidden === null) map.setFilter(layerId, filter ?? null);
    else
      map.setFilter(layerId, filter === undefined ? notHidden : ["all", filter as ExpressionSpecification, notHidden]);
  }
  debugLog("map:lifecycle", "基礎地図の店・施設から隠す種類", { layers: [...original.keys()], ...kinds });
}

interface BasemapTag {
  __rcBasemapPrepared?: boolean;
  __rcAreaLayerAnchorId?: string;
  /** 基礎地図の店・施設を描くレイヤーの配信元の絞り（id → 絞り）。 */
  __rcBasemapPoiFilters?: ReadonlyMap<string, FilterSpecification | undefined>;
  /** 配信元のスタイルの層（手当ての前の形）。 */
  __rcBasemapDeliveredLayers?: readonly LayerSpecification[];
  /** 基礎地図の層の、明るい地図の色の塗り（id → `*-color`の名前 → 値）。 */
  __rcBasemapPaint?: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
  /** 基礎地図の色の塗りへ今当てている地の明るさ。 */
  __rcBasemapTheme?: MapTheme;
}

function tagOf(map: MapLibreMap): BasemapTag {
  return map as unknown as BasemapTag;
}

/** 基礎地図をこのアプリの層を重ねられる形にする。同じスタイルに対しては1度しか実行しない。
 * - 細い道の縁取りを源泉の濃い灰へ描き替え、道の線の層を描いた画素を変えずにまとめる（`features/map/layers/basemapRoadLines.ts: mergeRoadLines`）
 * - 地上の歩く道の線の直後に、階段を描き直す層を足す（色は地の明るさで`themeBasemap`が替える）
 * - 店・施設を描くレイヤーの配信元の絞りを記録する（隠すのは`hideBasemapPois`）
 * - 面レイヤーの差し込み位置を求めて記録し、基礎地図が道路より後ろに置いている面をその手前へ動かす
 * - 文字に場所を譲る点の差し込み位置を求めて記録する
 * - 描き替えたあとの色の塗りを、明るい地図の色として記録する（見え方を当てるのは`themeBasemap`）
 *
 * 建物を道路より前へ動かすと、基礎地図そのものの見た目も「建物の上に道路」へ変わる。
 * この地図はpitchを持たない（建物は平面の足元だけが描かれる）ため影響は小さく、面レイヤーが
 * 建物に穴を開けられない利点が上回る。
 *
 * 位置が求まらないスタイルでは面が最前面へ戻る＝面の濃さだけで下の情報の読みやすさが
 * 決まる状態に落ちるため、黙って続けずログへ残す。 */
export function prepareBasemap(map: MapLibreMap): void {
  const tagged = tagOf(map);
  if (tagged.__rcBasemapPrepared) return;
  // `getStyle()`がundefinedを返すのは、スタイルが読み込まれる前（最初の読み込みと、差分にできず作り直す
  // `setStyle()`から新しいスタイルの`style.load`まで）だけ。差分で当てる間は今のスタイルを返す（`reloadStyle`）。
  // undefinedの間は解決済みにせず、読めるようになった後の呼び出しへ回す。
  const style: StyleSpecification | undefined = map.getStyle();
  if (style === undefined) return;
  tagged.__rcBasemapPrepared = true;
  tagged.__rcBasemapDeliveredLayers = style.layers;

  const recolored = style.layers.filter((layer) => MINOR_ROAD_CASING_LAYER_ID.test(layer.id)).map((layer) => layer.id);
  for (const layerId of recolored) {
    map.setPaintProperty(layerId, "line-color", palette.semantic.basemap_minor_road_casing);
  }
  debugLog("map:lifecycle", "基礎地図の細い道の縁取りを描き替えた層", { layers: recolored });
  const merged = mergeRoadLines(map.getStyle().layers);
  for (const { layer, members } of merged) {
    const order = map.getLayersOrder();
    const before = order[order.indexOf(members[members.length - 1]) + 1];
    for (const member of members) map.removeLayer(member);
    map.addLayer(layer, before);
  }
  debugLog("map:lifecycle", "基礎地図の道の線をまとめた層", { layers: merged.map(({ layer }) => layer.id) });

  const { layers } = map.getStyle();
  tagged.__rcBasemapPoiFilters = new Map(
    layers.flatMap((layer) =>
      "source-layer" in layer && layer["source-layer"] === POI_SOURCE_LAYER ? [[layer.id, layer.filter] as const] : [],
    ),
  );
  // ラスタの層は画像なので記録しない（libertyでは縮尺7未満だけに出る陰影の画像で、暗い地図でも明るいまま）。絵の印（道の番号の
  // 標識・バス停等）は不透明度を記録する（書かれていなければ既定の1）。
  tagged.__rcBasemapPaint = new Map(
    layers.flatMap((layer) => {
      if (layer.type === "raster") return [];
      const paint = Object.fromEntries(
        Object.entries(layer.paint ?? {}).filter(([name]) => name.endsWith("-color")),
      ) as Record<string, unknown>;
      if (layer.type === "symbol" && layer.layout?.["icon-image"] !== undefined)
        paint["icon-opacity"] = layer.paint?.["icon-opacity"] ?? 1;
      return Object.keys(paint).length === 0 ? [] : [[layer.id, paint] as const];
    }),
  );
  tagged.__rcBasemapTheme = "light";
  addStepsLayer(map, layers);
  const anchorIndex = areaLayerAnchorIndex(layers);
  const anchorId = anchorIndex < 0 ? undefined : layers[anchorIndex].id;
  tagged.__rcAreaLayerAnchorId = anchorId;
  if (anchorId === undefined) {
    debugLog("map:lifecycle", "面レイヤーの差し込み位置が求まらず、面を最前面へ積む", { anchorId: null }, "warn");
    return;
  }
  const lowered = basemapAreaLayersAfter(layers, anchorIndex);
  for (const layerId of lowered) map.moveLayer(layerId, anchorId);
  debugLog("map:lifecycle", "面レイヤーの差し込み位置", { anchorId, lowered });
}

/** 地上の歩く道の線の層の直後に、階段を描き直す層を足す。歩く道の線の層が無いスタイルでは足さない。 */
function addStepsLayer(map: MapLibreMap, layers: readonly LayerSpecification[]): void {
  const index = layers.findIndex((layer) => layer.id === PATH_LAYER_ID);
  const path = layers[index];
  if (path === undefined || path.type !== "line") {
    debugLog("map:lifecycle", "基礎地図に歩く道の線の層が無く、階段を描き直さない", { layer: PATH_LAYER_ID }, "warn");
    return;
  }
  map.addLayer(
    {
      id: BASEMAP_STEPS_LAYER_ID,
      type: "line",
      source: path.source,
      "source-layer": ROAD_NETWORK_SOURCE_LAYER,
      ...(path.minzoom === undefined ? {} : { minzoom: path.minzoom }),
      // 歩く道の線の層の絞り（地上の線だけ）に重ねて、橋・トンネルの階段は配信元の描き方のままにする。
      filter: [
        "all",
        ...(path.filter === undefined ? [] : [path.filter]),
        ["==", ["get", "subclass"], "steps"],
      ] as FilterSpecification,
      paint: {
        "line-color": stepsColor("light"),
        "line-width": STEPS.widthPx,
        "line-opacity": STEPS.opacity,
        ...(STEPS.dash === null ? {} : { "line-dasharray": [...STEPS.dash] }),
      },
    },
    layers[index + 1]?.id,
  );
}

/** 基礎地図の色の塗りと絵の印の不透明度を地の明るさに合わせる（`prepareBasemap`が記録した明るい地図の値から求める）。
 * 今当てている地の明るさと同じなら何もしない——塗りが式で道の種類ごとに色を分ける層は、塗りを変えるとタイルを組み直すため。 */
export function themeBasemap(map: MapLibreMap, theme: MapTheme): void {
  const tagged = tagOf(map);
  const recorded = tagged.__rcBasemapPaint;
  if (recorded === undefined || tagged.__rcBasemapTheme === theme) return;
  for (const [layerId, paint] of recorded)
    for (const [name, value] of Object.entries(themedPaint(theme, paint)))
      map.setPaintProperty(
        layerId,
        name as Parameters<MapLibreMap["setPaintProperty"]>[1],
        value as Parameters<MapLibreMap["setPaintProperty"]>[2],
      );
  if (map.getLayer(BASEMAP_STEPS_LAYER_ID) !== undefined)
    map.setPaintProperty(BASEMAP_STEPS_LAYER_ID, "line-color", stepsColor(theme));
  tagged.__rcBasemapTheme = theme;
  debugLog("map:lifecycle", "基礎地図の地の明るさ", { theme, layers: recorded.size });
}

/** 配信元のスタイルの層（`prepareBasemap`が層をまとめる前の形）。手当ての前ならいまのスタイルの層。 */
export function deliveredBasemapLayers(map: MapLibreMap): readonly LayerSpecification[] {
  const tagged = tagOf(map);
  return (tagged.__rcBasemapPrepared ? tagged.__rcBasemapDeliveredLayers : undefined) ?? map.getStyle().layers;
}

/** 面レイヤーの差し込み位置（`prepareBasemap`が記録したもの）。記録が無い・今のスタイルに無いときは
 * undefined（差し込まず最前面へ）——**今のスタイルに無いidを`addLayer`へ渡すと例外になる**。 */
export function areaLayerAnchor(map: MapLibreMap): string | undefined {
  const anchorId = tagOf(map).__rcAreaLayerAnchorId;
  return anchorId !== undefined && map.getLayer(anchorId) ? anchorId : undefined;
}

/** スタイルを`url`から取り直し、新しいスタイルが読み込まれたら（`style.load`）、次の`prepareBasemap`が新しいスタイルに
 * 対して改めて走るようにしてから`onLoaded`を呼ぶ。準備を解くのは読み込まれたあと——MapLibreの`setStyle`は既定で今の
 * スタイルとの差分を当て、差分が届くまで`getStyle()`は今の（このアプリの層を足し、店・施設を隠した）スタイルを返すので、
 * その間に準備し直すと、隠した後の絞りを配信元の絞りとして記録する。
 *
 * `url`を取れなかったら`style.load`は来ず、今のスタイルがそのまま残るので、代わりに`onFailed`を呼ぶ。MapLibreは
 * その失敗を、取りに行ったURLを持つ`error`の出来事でだけ知らせる。 */
export function reloadStyle(
  map: MapLibreMap,
  url: string,
  handlers: { readonly onLoaded: () => void; readonly onFailed: () => void },
): void {
  function handleLoad() {
    map.off("error", handleError);
    tagOf(map).__rcBasemapPrepared = false;
    handlers.onLoaded();
  }
  function handleError(event: MapLibreErrorEvent) {
    if ((event.error as { url?: unknown } | undefined)?.url !== url) return;
    map.off("style.load", handleLoad);
    map.off("error", handleError);
    handlers.onFailed();
  }
  map.once("style.load", handleLoad);
  map.on("error", handleError);
  map.setStyle(url);
}

/** スタイルが読み込まれたら（タイルが描ける前の`style.load`）1度だけ実行し、一度読み込まれた後はすぐ実行する。基礎地図の層の書き換えを
 * 最初の描画より前に済ませる口——`runWhenStyleReady`の`load`はタイルが描けた後に来るので、それを待つと書き換える前の地図が見える。 */
export function runWhenStyleLoaded(map: MapLibreMap, fn: () => void) {
  if (hasBaseMapStyle(map)) fn();
  else map.once("style.load", () => fn());
}

/** 地図が一度描けたら（`load`）1度だけ実行し、一度描けた後はすぐ実行する。 */
export function runWhenStyleReady(map: MapLibreMap, fn: () => void) {
  if (hasBaseMapLoaded(map)) fn();
  else map.once("load", () => fn());
}
