import type { HardSpot, RouteSegmentDetail } from "@/types/route";

/** ルート編集の名前の札か、難所の種類の印。押すと`onPress`を呼ぶ。 */
export interface RouteEditTag {
  readonly key: string;
  readonly at: readonly [number, number];
  readonly text: string;
  /** 難所の種類。あれば、名前`text`の札の代わりに種類の印を置く。 */
  readonly kind: HardSpot["kind"] | null;
  readonly pressed: boolean;
  readonly onPress: () => void;
}

/** ルート編集の間に、選んでいるルートの線に替えて地図に描くもの。 */
export interface RouteEditLook {
  /** 負荷の色で描く区間。`faded`は、選んでいない候補と、候補に替えても変わらない道。 */
  readonly segments: readonly {
    readonly segment: RouteSegmentDetail;
    readonly path: readonly GeoJSON.Position[];
    readonly faded: boolean;
  }[];
  /** 押せる線。候補が並ぶ間は候補の、ほかは今のルート。 */
  readonly options: readonly { readonly id: string; readonly path: readonly GeoJSON.Position[] }[];
  /** 選んだ区間の色で囲む区間。無ければnull。 */
  readonly ringed: readonly GeoJSON.Position[] | null;
  readonly tags: readonly RouteEditTag[];
}
