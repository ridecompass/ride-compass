/** 道に規制を描く層（ルートが守る規制の層と、警察の台帳の参考の層）の宣言と、宣言の行から描く値を引く判断。地図の描き方・凡例・
 * 押したときの小窓が同じ宣言を読む——別々に持つと、同じ種類が地図と凡例で違う絵・違う行になる。 */
import { mapDisplay } from "@/types/generated/mapDisplay";
import type palette from "@/types/generated/palette.json";
import type regionTileConfig from "@/types/generated/region-tile-config.json";

/** 層の間で共有する、通れる向きのプロパティと模様の寸法。 */
export const REGULATION = mapDisplay.regulation;

/** 規制の種類を描く絵: 通れない道の縞・一方通行の走れる向きの帯・曲がる所の印・一時停止の丸。 */
export type RegulationMark = "stripe" | "band" | "turn" | "stop";
/** 曲がる所の標識の通れる向き。 */
export type TurnArrow = "left" | "straight" | "right";

/** 曲がる所の描き方: 通れる向きの組を矢印にした標識（入る向きに回す）か、白抜きの丸。 */
export type RegulationTurnStyle =
  | {
      readonly style: "sign";
      readonly property: string;
      readonly bearingProperty: string;
      readonly values: Readonly<Record<string, readonly TurnArrow[]>>;
      readonly sizePx: number;
      readonly setbackPx: number;
    }
  | { readonly style: "ring"; readonly radiusPx: number; readonly widthPx: number };

export type RegulationKind = {
  readonly label: string;
  readonly mark: RegulationMark;
  readonly initiallyShown: boolean;
  /** 行に入る地物の、層の`kindProperty`の値。 */
  readonly values: readonly string[];
};

export type RegulationLayer = {
  /** 地図の層の id。 */
  readonly id: string;
  /** 読む道の区間の線のタイルの名前。 */
  readonly roadLayer: keyof typeof regionTileConfig.road_layers;
  readonly kindProperty: string;
  readonly colors: Readonly<Record<"stripe" | "stripeGap" | "band" | "chevron", keyof typeof palette.semantic>>;
  /** 道の縁の外へずらして細く描く寸法。null なら道の上に、背景の地図が道を描く太さで描く。 */
  readonly beside: { readonly gapPx: number; readonly bandWidthPx: number } | null;
  readonly turn: RegulationTurnStyle;
  readonly stop: { readonly radiusPx: number } | null;
  /** 押したときの小窓の文のプロパティと断り。null なら押せない。 */
  readonly tap: { readonly textProperty: string; readonly notice: string } | null;
  /** どの種類の値でもない縞の行。null ならその縞を描かない。 */
  readonly rest: { readonly label: string; readonly description: string } | null;
  readonly markDescriptions: Readonly<Partial<Record<RegulationMark, string>>>;
  /** 凡例の行を持つ規制の種類（並びは凡例の並び）。 */
  readonly kinds: Readonly<Record<string, RegulationKind>>;
};

/** 層の並び（地図の重なりと凡例の並び）。 */
export const REGULATION_LAYERS: readonly RegulationLayer[] = Object.entries(REGULATION.layers).map(([id, layer]) => ({
  id,
  ...layer,
}));

/** どの種類の値でもない縞の行（`rest`）の凡例の鍵（ほかの行の鍵は種類）。 */
export const REGULATION_REST_KEY = "stripe";

/** 層`layer`の種類のうち、絵`marks`のどれかで描き、凡例で隠した行`hiddenKeys`に入る（`hidden`が真）か入らないもの。 */
export function kindsOf(
  layer: RegulationLayer,
  marks: readonly RegulationMark[],
  hiddenKeys: readonly string[],
  hidden = false,
): readonly RegulationKind[] {
  return Object.entries(layer.kinds)
    .filter(([key, kind]) => marks.includes(kind.mark) && hiddenKeys.includes(key) === hidden)
    .map(([, kind]) => kind);
}

/** 種類`kinds`の行に入る、`kindProperty`の値。 */
export function kindValues(kinds: readonly RegulationKind[]): readonly string[] {
  return kinds.flatMap((kind) => kind.values);
}
