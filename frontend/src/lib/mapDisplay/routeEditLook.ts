import type { HardSpot, RouteSegmentDetail } from "@/types/route";

/** ルートに置く、名前の札か、難所の印。押すと`onPress`を呼ぶ。 */
export interface RouteTag {
  readonly key: string;
  readonly at: readonly [number, number];
  readonly text: string;
  /** 難所。あれば難所の印を置き、名前`text`は`named`の間だけ添える。 */
  readonly spot: HardSpot | null;
  readonly pressed: boolean;
  /** 押しているのがこの1つだけか。まとめて押した印に名前を添えると、近い所で重なる。 */
  readonly named: boolean;
  readonly onPress: () => void;
}

/** 見せているルートに重ねて地図に置くもの。 */
export interface RouteMarks {
  /** 選んだ区間の色で囲む区間。 */
  readonly ringed: readonly (readonly GeoJSON.Position[])[];
  readonly tags: readonly RouteTag[];
}

/** ルート編集の間に、選んでいるルートの線に替えて地図に描くもの。 */
export interface RouteEditLook extends RouteMarks {
  /** 負荷の色で描く区間。`faded`は、選んでいない候補と、候補に替えても変わらない道。 */
  readonly segments: readonly {
    readonly segment: RouteSegmentDetail;
    readonly path: readonly GeoJSON.Position[];
    readonly faded: boolean;
  }[];
  /** 押せる線。候補が並ぶ間は候補の、ほかは今のルート。 */
  readonly options: readonly { readonly id: string; readonly path: readonly GeoJSON.Position[] }[];
}
