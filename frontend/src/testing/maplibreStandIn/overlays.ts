/** 地図に置く印（`Marker`）とポップアップ（`Popup`）の代役。渡された要素を地図の器へ置く。 */
import { Evented } from "./evented";
import type { StandInMap } from "./map";

type LngLat = { lng: number; lat: number };

function toLngLat(value: readonly [number, number] | LngLat): LngLat {
  return "lng" in value ? { lng: value.lng, lat: value.lat } : { lng: value[0], lat: value[1] };
}

export class Marker extends Evented {
  readonly element: HTMLElement;
  draggable: boolean;
  private lngLat: LngLat = { lng: 0, lat: 0 };
  private map: StandInMap | null = null;
  private rotation = 0;
  private readonly alignedToMap: boolean;
  /** 地点から画面でずらす量（右と下へのピクセル）。MapLibre と同じく、印を回しても画面の向きのまま。 */
  readonly offset: [number, number];

  constructor(options: {
    element: HTMLElement;
    draggable?: boolean;
    rotationAlignment?: "map" | "viewport" | "auto";
    offset?: [number, number];
  }) {
    super();
    this.element = options.element;
    this.draggable = options.draggable ?? false;
    this.alignedToMap = options.rotationAlignment === "map";
    this.offset = options.offset ?? [0, 0];
  }

  setLngLat(lngLat: readonly [number, number] | LngLat) {
    this.lngLat = toLngLat(lngLat);
    return this;
  }

  getLngLat() {
    return this.lngLat;
  }

  getElement() {
    return this.element;
  }

  setRotation(rotation = 0) {
    this.rotation = rotation;
    return this;
  }

  /** 画面で印を回している角度（上から時計回りの度）。地図に合わせた（`rotationAlignment: "map"`）印は地図の向きの分だけ戻る。 */
  screenRotationDeg() {
    return this.rotation - (this.alignedToMap ? (this.map?.getBearing() ?? 0) : 0);
  }

  setDraggable(draggable: boolean) {
    this.draggable = draggable;
    return this;
  }

  addTo(map: StandInMap) {
    this.map = map;
    map.markers.add(this);
    map.getContainer().append(this.element);
    return this;
  }

  remove() {
    this.map?.markers.delete(this);
    this.element.remove();
    return this;
  }
}

export class Popup extends Evented {
  /** MapLibre と同じく、置き直すたびに読む設定（向き`anchor`等）。 */
  readonly options: { anchor?: string; offset?: unknown; [key: string]: unknown };
  private lngLat: LngLat = { lng: 0, lat: 0 };
  private content: Node | null = null;
  private onMap = false;

  constructor(options: { anchor?: string; offset?: unknown; [key: string]: unknown } = {}) {
    super();
    this.options = { ...options };
  }

  /** MapLibre と同じく、指す物から離す幅（数か、ずらす量`[x, y]`）を置き換える。 */
  setOffset(offset: number | [number, number]) {
    this.options.offset = offset;
    return this;
  }

  addClassName(className: string) {
    if (this.content instanceof HTMLElement) this.content.classList.add(className);
    return this;
  }

  removeClassName(className: string) {
    if (this.content instanceof HTMLElement) this.content.classList.remove(className);
    return this;
  }

  /** 地図に載っている間の、中身を収めた要素。 */
  getElement(): HTMLElement | undefined {
    return this.onMap && this.content instanceof HTMLElement ? this.content : undefined;
  }

  setLngLat(lngLat: readonly [number, number] | LngLat) {
    this.lngLat = toLngLat(lngLat);
    return this;
  }

  getLngLat() {
    return this.lngLat;
  }

  setDOMContent(content: Node) {
    this.content = content;
    return this;
  }

  addTo(map: StandInMap) {
    if (this.content !== null) map.getContainer().append(this.content);
    this.onMap = true;
    return this;
  }

  /** MapLibre と同じく、地図に載っていたときだけ "close" を出す。 */
  remove() {
    if (this.content !== null) this.content.parentNode?.removeChild(this.content);
    if (this.onMap) {
      this.onMap = false;
      this.fire("close");
    }
    return this;
  }
}
