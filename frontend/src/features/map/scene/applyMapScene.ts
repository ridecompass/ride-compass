import {
  ErrorEvent,
  type FilterSpecification,
  type LayerSpecification,
  type SourceSpecification,
  type StyleSetterOptions,
} from "maplibre-gl";

import {
  basemapAnchorOf,
  orderedSceneLayers,
  type BasemapAnchor,
  type MapScene,
  type MapSceneImageOptions,
  type MapSceneLayer,
  type MapSceneSource,
} from "./mapScene";

// 足すたびの地図全体の検査を外す。理由と、宣言の誤り・口の変化の見張りは docs/modules/frontend/map-scene.md「表示層の実装」。
const WITHOUT_VALIDATION: StyleSetterOptions = { validate: false };

/** 地図のうち scene が使う口だけを表した形。MapLibre の `Map` はそのまま渡せる。 */
export type MapSceneTarget = {
  getSource(id: string): unknown;
  readonly style: {
    addSource(id: string, source: SourceSpecification, options: StyleSetterOptions): unknown;
    addLayer(layer: LayerSpecification, beforeId: string | undefined, options: StyleSetterOptions): unknown;
  };
  _update(updateStyle: boolean): unknown;
  fire(event: ErrorEvent): unknown;
  removeSource(id: string): unknown;
  removeLayer(id: string): unknown;
  setFilter(layerId: string, filter?: FilterSpecification | null): unknown;
  setPaintProperty(layerId: string, name: string, value: unknown): unknown;
  setLayoutProperty(layerId: string, name: string, value: unknown): unknown;
  hasImage(id: string): boolean;
  addImage(id: string, image: ImageData, options: MapSceneImageOptions): unknown;
};

type ApplyMapSceneOptions = {
  /** いま載っているべき宣言。 */
  readonly scene: MapScene;
  /**
   * 前回この関数が当てた宣言。**ソース・レイヤーは地図を読み返さず、これを地図の状態そのものとして
   * 扱う**（絵だけは地図に有るかで足す）。スタイルを差し替えたら `EMPTY_MAP_SCENE` を渡す。
   */
  readonly previous: MapScene;
  /**
   * 基礎地図へ潜る段を、それぞれこのレイヤーの直下へ差し込む（`roads` は道路網の始まり）。
   * 基礎地図のどこが位置になるかは呼び出し側が決め、この関数は地図を調べない。undefinedならその段も他の段と同じく
   * 基礎地図の上へ載る（段どうしの前後だけは保たれる）。
   */
  readonly basemapAnchors: Readonly<Record<BasemapAnchor, string | undefined>>;
};

/**
 * scene を地図へ当てる唯一の関数。前回との差分だけを触り、scene が名指ししていない
 * レイヤー・ソース（基礎地図など）には触れない。
 */
export function applyMapScene(map: MapSceneTarget, options: ApplyMapSceneOptions): void {
  const { scene, previous, basemapAnchors } = options;

  const previousSources = new Map(previous.sources.map((s) => [s.id, s]));
  const nextSourceIds = new Set(scene.sources.map((s) => s.id));
  const previousLayers = new Map(previous.layers.map((l) => [l.spec.id, l]));

  // ソースを作り直すのは、作った後に変えられない宣言が変わったときだけ。
  const recreated = new Set(
    scene.sources
      .filter((source) => {
        const before = previousSources.get(source.id);
        return before !== undefined && !isSameValue(before.spec, source.spec);
      })
      .map((source) => source.id),
  );

  const ordered = orderedSceneLayers(scene);
  const keptIds = new Set(ordered.map((layer) => layer.spec.id));
  const present = new Set<string>();
  for (const [id, layer] of previousLayers) {
    const sourceId = sourceIdOf(layer.spec);
    const staysOnMap = keptIds.has(id) && !(sourceId !== undefined && recreated.has(sourceId));
    if (staysOnMap) present.add(id);
    else map.removeLayer(id);
  }

  for (const id of previousSources.keys()) {
    if (nextSourceIds.has(id) && !recreated.has(id)) continue;
    map.removeSource(id);
  }

  // 絵は前回の宣言ではなく地図に有るかで足す。スタイルを差分で差し替えても地図に残り、同じ id を足し直すと
  // 地図が誤りを出す。記号のレイヤーより先に足す。
  for (const image of scene.images) {
    if (map.hasImage(image.id)) continue;
    const { data, options } = image.draw();
    map.addImage(image.id, data, options);
  }

  for (const source of scene.sources) {
    const before = recreated.has(source.id) ? undefined : previousSources.get(source.id);
    if (before === undefined) {
      addWithoutValidation(map, (style) => style.addSource(source.id, sourceSpecFor(source), WITHOUT_VALIDATION));
    } else if (!isSameValue(before.content?.spec, source.content?.spec)) {
      source.content?.replace(map.getSource(source.id));
    }
  }

  ordered.forEach((layer, index) => {
    const id = layer.spec.id;
    const before = previousLayers.get(id);
    if (before !== undefined && present.has(id)) {
      updateLayer(map, layer, before);
      return;
    }
    const beforeId = anchorFor(layer, ordered.slice(index + 1), present, basemapAnchors);
    addWithoutValidation(map, (style) => {
      // 検査を外すと、無いソースを名指す層は地図に入ってから投げ、その層への後の操作もすべて投げる。
      const sourceId = sourceIdOf(layer.spec);
      if (sourceId !== undefined && map.getSource(sourceId) === undefined) {
        throw new Error(`Source "${sourceId}" of layer "${id}" is not on the map.`);
      }
      style.addLayer(layerSpecFor(layer), beforeId, WITHOUT_VALIDATION);
    });
    present.add(id);
  });
}

/**
 * 検査を外した足す口は、誤った宣言（絞り込み・塗りの式等）で例外を投げる。検査があるときと同じく、その1つだけを足さずに
 * 地図の誤りの出来事にし、残りを足し続ける（投げたまま上へ返すと、残りの層が当たらず頁ごと誤りの画面になる）。
 */
function addWithoutValidation(map: MapSceneTarget, add: (style: MapSceneTarget["style"]) => unknown): void {
  try {
    add(map.style);
  } catch (error) {
    // 聞く者の無い地図でもコンソールへ出るよう、MapLibre が検査で断ったときと同じ形の出来事にする。
    map.fire(new ErrorEvent(error as Error));
    return;
  }
  map._update(true);
}

/**
 * 1枚足すときの差し込み位置。同じ基礎地図の位置へ潜る段のうち、段の順で自分より前面にあり、
 * かつ既に地図へ載っている最初のレイヤーの直下へ入れる——これで、足す順に関わらず段の順が保たれる。
 */
function anchorFor(
  layer: MapSceneLayer,
  laterLayers: readonly MapSceneLayer[],
  present: ReadonlySet<string>,
  basemapAnchors: Readonly<Record<BasemapAnchor, string | undefined>>,
): string | undefined {
  const basemapAnchorIdOf = (candidate: MapSceneLayer): string | undefined => {
    const anchor = basemapAnchorOf(candidate.tier);
    return anchor === null ? undefined : basemapAnchors[anchor];
  };
  const anchorId = basemapAnchorIdOf(layer);
  for (const later of laterLayers) {
    if (basemapAnchorIdOf(later) !== anchorId) continue;
    if (present.has(later.spec.id)) return later.spec.id;
  }
  return anchorId;
}

function sourceSpecFor(source: MapSceneSource): SourceSpecification {
  return {
    ...source.spec,
    ...(source.content?.spec ?? {}),
  } as unknown as SourceSpecification;
}

function updateLayer(map: MapSceneTarget, layer: MapSceneLayer, before: MapSceneLayer): void {
  const id = layer.spec.id;

  applyRecordDiff(paintOf(before.spec), paintOf(layer.spec), (name, value) => {
    map.setPaintProperty(id, name, value);
  });
  applyRecordDiff(layoutWithoutVisibility(before.spec), layoutWithoutVisibility(layer.spec), (name, value) => {
    map.setLayoutProperty(id, name, value);
  });

  if (before.visible !== layer.visible) {
    map.setLayoutProperty(id, "visibility", visibilityOf(layer));
  }
  if (!isSameValue(before.filter, layer.filter)) {
    map.setFilter(id, layer.filter ?? null);
  }
}

function visibilityOf(layer: MapSceneLayer): "visible" | "none" {
  return layer.visible ? "visible" : "none";
}

/**
 * `LayerSpecification` は `type` ごとの合併型のため、layout を差し替えた形を
 * 合併型として組み立て直せない。
 */
function layerSpecFor(layer: MapSceneLayer): LayerSpecification {
  const spec: Record<string, unknown> = {
    ...(layer.spec as unknown as Record<string, unknown>),
    layout: {
      ...layoutWithoutVisibility(layer.spec),
      visibility: visibilityOf(layer),
    },
  };
  delete spec.filter;
  if (layer.filter !== undefined) spec.filter = layer.filter;
  return spec as unknown as LayerSpecification;
}

function sourceIdOf(spec: LayerSpecification): string | undefined {
  return (spec as { source?: string }).source;
}

function paintOf(spec: LayerSpecification): Record<string, unknown> {
  return (spec as { paint?: Record<string, unknown> }).paint ?? {};
}

function layoutWithoutVisibility(spec: LayerSpecification): Record<string, unknown> {
  const layout = { ...((spec as { layout?: Record<string, unknown> }).layout ?? {}) };
  delete layout.visibility;
  return layout;
}

/** 消えたプロパティは `null` で既定へ戻す（MapLibre の指定の外し方）。 */
function applyRecordDiff(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  set: (name: string, value: unknown) => void,
): void {
  for (const [name, value] of Object.entries(after)) {
    if (!isSameValue(before[name], value)) set(name, value);
  }
  for (const name of Object.keys(before)) {
    if (!(name in after)) set(name, null);
  }
}

// 依存に深い比較を持たず（maplibre-gl・style-spec も公開しない）、比べるのは宣言の JSON の値だけなので自前で持つ。
function isSameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => isSameValue(item, b[i]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => key in b && isSameValue(a[key], b[key]));
  }
  return false;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
