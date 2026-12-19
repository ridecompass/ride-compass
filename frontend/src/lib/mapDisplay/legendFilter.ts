// 凡例の1行。道路の線の分類とルートの色分けのモード（routeStyleModes.ts）が同じ凡例UIを共有するため、両方が読むこの層に置く。

import { mapDisplay } from "@/types/generated/mapDisplay";
import type { primaryAttributes } from "@/types/generated/primaryAttributes";
import type { HazardBadge, WeatherMark } from "./weatherMarks";

type DisplayCategory = (typeof primaryAttributes)[number]["display_axes"][number]["categories"][number];

/** 源泉が点の行に付ける絵記号の名前。 */
export type PointGlyph = Extract<DisplayCategory, { glyph: string }>["glyph"];

export interface LegendEntry {
  /** カテゴリの安定識別子（表示/非表示状態のキー。ラベル文言の変更に影響されない） */
  key: string;
  color: string;
  label: string;
  /** 行に見せる短い名前。持つ行も、読み上げと（i）は`label`で呼ぶ。 */
  shortLabel?: string | null;
  /** 行の（i）から開く、この行に何が入るかの説明。行を宣言しているbackendの宣言が持ち、画面は書かない。
   * 持たない行（数の範囲の段・名前が説明そのものの行）には（i）を出さない。 */
  description?: string;
  /** 大きさで意味を示す行の見本の直径。持つ行は色ではなく大きさを見せる（地図の点と同じ大きさ）。`glyph`も持てば、その絵の外形で見せる。 */
  diameterPx?: number;
  /** 地図で線として描く行か。見本を地図と同じ線の形で見せる（持たない行は点の形）。 */
  line?: true;
  /** 地図で模様（縞・帯）で描く線の行の見本の塗り（CSS の`background`）。持つ行は`color`でなく模様を見せる。 */
  pattern?: string;
  /** 地図でこの絵記号で描く行。見本も同じ形で見せる（線の絵記号は角丸の四角の枠に載せ、標識の絵記号は標識の形）。 */
  glyph?: PointGlyph;
  /** 地図でこの天気の印（行の色の線）で描く行。見本も同じ印で見せる。 */
  mark?: WeatherMark;
  /** 災害の範囲の印の背景（注意報・警報）。持つ行は、行の色で背景を塗り、`mark`があれば中に載せた印で見せる。 */
  badge?: HazardBadge;
  /** 値が無いものの受け皿（不明・データなし）の行か。段の並びには数えない。 */
  isFallback?: boolean;
  /** 行の右に添える短い語（道路の色を避け方ごとにしたときの、その道の避け方の名前）。 */
  note?: string;
  /** 行を束ねる小見出しの名前。続く行の同じ名前は1つの小見出しの下に並ぶ。無い行は小見出しを持たない。 */
  group?: string | null;
}

/** 凡例の色見本の縁取り（className）。見本を描くところはどれもこれを付ける。 */
export const LEGEND_SWATCH_RING_CLASS = "ring-1 ring-foreground";

/** 地図の破線（`line-dasharray`。線と隙間の長さは線の太さに掛けた倍率）を、同じ太さで引いたときの長さの比で見せる見本の塗り。 */
export function dashedSwatch(color: string, dash: readonly number[], widthPx: number): string {
  const [line, gap] = dash.map((length) => length * widthPx);
  return `repeating-linear-gradient(90deg, ${color} 0 ${line}px, transparent ${line}px ${line + gap}px)`;
}

/** 凡例の色見本の塗り。値が無い行は、地図の値の無い道の破線と同じ比で途切れた見本にする。 */
export function legendSwatchBackground(entry: LegendEntry): string {
  if (entry.pattern !== undefined) return entry.pattern;
  if (entry.isFallback !== true) return entry.color;
  return dashedSwatch(entry.color, mapDisplay.noDataDash, mapDisplay.road.lineWidthPx);
}
