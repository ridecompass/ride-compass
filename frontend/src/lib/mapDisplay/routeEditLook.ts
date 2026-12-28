import type { RouteSegmentDetail } from "@/types/route";

/** ルート編集の候補の名前の札か、区間の番号の丸。押すと`onPress`を呼ぶ。 */
export interface RouteEditTag {
  readonly key: string;
  readonly at: readonly [number, number];
  /** 数なら区間の番号の丸、文字なら名前の札。 */
  readonly text: number | string;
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
  /** 押して選べる候補の線。 */
  readonly options: readonly { readonly id: string; readonly path: readonly GeoJSON.Position[] }[];
  readonly onOptionSelect: (id: string) => void;
  /** 選んだ区間の色で囲む区間。無ければnull。 */
  readonly ringed: readonly GeoJSON.Position[] | null;
  readonly tags: readonly RouteEditTag[];
}
