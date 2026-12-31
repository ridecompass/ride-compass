import type { MapSceneImage } from "@/features/map/scene/mapScene";
import { drawCanvasIcon, ICON_PIXEL_RATIO } from "@/features/map/layers/canvasIcon";
import {
  REGULATION,
  type RegulationLayer,
  type RegulationMark,
  type TurnArrow,
} from "@/lib/mapDisplay/regulationLayers";
import { semanticColorsOn, type MapTheme } from "@/lib/mapTheme";

// 道に規制を描く層の絵: 通れない道の縞と、一方通行の帯の模様（線に沿って繰り返す絵。`line-pattern`）と、曲がる所の標識。模様の線は
// 絵の高さを線の太さへ縮めて描くので、縞と帯は線の幅いっぱいに出る。寸法と色の名前は層の宣言（`lib/mapDisplay/regulationLayers.ts`）が持つ。

/** 縞の1周期の半分（px。縞の色と間の色の幅）。 */
const STRIPE_HALF = REGULATION.stripePeriodPx / 2;

/** 縞（縞の色・間の色）と帯（帯の色・山形の色）の色。曲がる所の標識と丸も帯の色（標識の矢印は山形の色）で描く。 */
type RegulationColors = Readonly<Record<keyof RegulationLayer["colors"], string>>;

/** 斜めの縞の1周期（正方形）。 */
function drawStripe(colors: RegulationColors): ImageData {
  const size = REGULATION.stripePeriodPx * ICON_PIXEL_RATIO;
  return drawCanvasIcon(size, (ctx) => {
    ctx.fillStyle = colors.stripeGap;
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = colors.stripe;
    for (const x of [-size, 0, size]) {
      ctx.beginPath();
      ctx.moveTo(x, size);
      ctx.lineTo(x + size / 2, size);
      ctx.lineTo(x + size, 0);
      ctx.lineTo(x + size / 2, 0);
      ctx.closePath();
      ctx.fill();
    }
  });
}

/** 山形の3点（一辺1の正方形の中の位置）。`along`なら線の進む向き（絵の右）を、そうでなければ逆を指す。 */
function chevronPoints(along: boolean): readonly (readonly [number, number])[] {
  const [tail, tip] = along ? [0.3, 0.68] : [0.7, 0.32];
  return [
    [tail, 0.15],
    [tip, 0.5],
    [tail, 0.85],
  ];
}

/** 薄い帯に山形を1つ（正方形）。 */
function drawChevron(along: boolean, colors: RegulationColors): ImageData {
  const size = REGULATION.chevronSpacingPx * ICON_PIXEL_RATIO;
  return drawCanvasIcon(size, (ctx) => {
    ctx.globalAlpha = REGULATION.bandOpacity;
    ctx.fillStyle = colors.band;
    ctx.fillRect(0, 0, size, size);
    ctx.globalAlpha = 1;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = colors.chevron;
    ctx.lineWidth = REGULATION.chevronStrokePx * ICON_PIXEL_RATIO;
    ctx.beginPath();
    for (const [x, y] of chevronPoints(along)) ctx.lineTo(x * size, y * size);
    ctx.stroke();
  });
}

/** 曲がる所の標識の、通れる向きごとの矢印（一辺1の正方形の中の SVG の道。上が入る向き）。矢印は下の端から中心を通って伸び、
 * 丸の縁の近くまで届かせ、矢じりは隣の向きの矢じりと角が離れる大きさにする。 */
const TURN_ARROW_PATHS: Readonly<Record<TurnArrow, string>> = {
  left: "M0.5 0.5 H0.17 M0.27 0.4 L0.17 0.5 L0.27 0.6",
  straight: "M0.5 0.5 V0.17 M0.4 0.27 L0.5 0.17 L0.6 0.27",
  right: "M0.5 0.5 H0.83 M0.73 0.4 L0.83 0.5 L0.73 0.6",
};
/** 矢印の線の太さ（一辺1に対する割合）。 */
const TURN_ARROW_STROKE = 0.12;

function turnArrowPath(kinds: readonly TurnArrow[]): string {
  return ["M0.5 0.84 V0.5", ...kinds.map((kind) => TURN_ARROW_PATHS[kind])].join(" ");
}

/** 帯の色の丸に、通れる向き`kinds`の山形の色の矢印（一辺`sizePx`の正方形）。 */
function drawTurnSign(kinds: readonly TurnArrow[], sizePx: number, colors: RegulationColors): ImageData {
  const size = sizePx * ICON_PIXEL_RATIO;
  return drawCanvasIcon(size, (ctx) => {
    ctx.scale(size, size);
    ctx.fillStyle = colors.band;
    ctx.beginPath();
    ctx.arc(0.5, 0.5, 0.5, 0, 2 * Math.PI);
    ctx.fill();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = colors.chevron;
    ctx.lineWidth = TURN_ARROW_STROKE;
    ctx.stroke(new Path2D(turnArrowPath(kinds)));
  });
}

/** 凡例の見本: 地図で描く色と塗り（CSS の`background`）と、線で見せるか丸の直径で見せるか。 */
type RegulationSwatch = { readonly color: string; readonly pattern: string } & (
  { readonly line: true } | { readonly diameterPx: number }
);

/** 地の明るさ`theme`の地図に描く、層`layer`の絵（id は層の id と地の明るさから作る。地図は同じ id の絵を描き直さない）と、縞・帯の
 * 向きごとの絵の id と、曲がる所の標識の絵の id の頭（続けて標識の値を書く）と、種類を描く絵ごとの凡例の見本（地図と同じ色と形。
 * 宣言に描き方の無い絵は持たない）と、点の色。 */
export function regulationPatterns(layer: RegulationLayer, theme: MapTheme) {
  const semantic = semanticColorsOn(theme);
  const colors = Object.fromEntries(
    Object.entries(layer.colors).map(([part, name]) => [part, semantic[name]]),
  ) as RegulationColors;
  const head = `${layer.id}-${theme}`;
  const ids = {
    stripe: `${head}-stripe`,
    along: `${head}-one-way-along`,
    against: `${head}-one-way-against`,
    turnSign: `${head}-turn-sign-`,
  };
  const turn = layer.turn;
  const images: readonly MapSceneImage[] = [
    { id: ids.stripe, draw: () => ({ data: drawStripe(colors), options: { pixelRatio: ICON_PIXEL_RATIO } }) },
    { id: ids.along, draw: () => ({ data: drawChevron(true, colors), options: { pixelRatio: ICON_PIXEL_RATIO } }) },
    { id: ids.against, draw: () => ({ data: drawChevron(false, colors), options: { pixelRatio: ICON_PIXEL_RATIO } }) },
    ...(turn.style === "sign"
      ? Object.entries(turn.values).map(([value, kinds]) => ({
          id: `${ids.turnSign}${value}`,
          draw: () => ({ data: drawTurnSign(kinds, turn.sizePx, colors), options: { pixelRatio: ICON_PIXEL_RATIO } }),
        }))
      : []),
  ];
  const swatches: Partial<Record<RegulationMark, RegulationSwatch>> = {
    stripe: { color: colors.stripe, line: true, pattern: stripeSwatch(colors) },
    band: { color: colors.band, line: true, pattern: oneWayBandSwatch(colors) },
    turn:
      turn.style === "sign"
        ? { color: colors.band, diameterPx: turn.sizePx, pattern: turnSignSwatch(colors) }
        : {
            color: colors.band,
            diameterPx: turn.radiusPx * 2,
            pattern: ringSwatch(colors.band, turn.widthPx / (turn.radiusPx * 2)),
          },
    ...(layer.stop === null
      ? {}
      : {
          stop: {
            color: colors.band,
            diameterPx: layer.stop.radiusPx * 2,
            pattern: circleSwatch(`<circle cx="0.5" cy="0.5" r="0.5" fill="${colors.band}"/>`),
          },
        }),
  };
  return { ids, images, swatches, color: colors.band };
}

/** 凡例の見本の塗り（CSS の`background`）。地図の模様と同じ色と形を、見本の高さへ縮めて繰り返す。 */
function stripeSwatch(colors: RegulationColors): string {
  return `repeating-linear-gradient(135deg, ${colors.stripe} 0 ${STRIPE_HALF}px, ${colors.stripeGap} ${STRIPE_HALF}px ${REGULATION.stripePeriodPx}px)`;
}

/** 帯の見本: 一辺`size`の正方形の帯に、線`path`（一辺1の正方形の中の位置で書いた SVG の道）を引いた1周期を、見本の高さへ縮めて
 * 繰り返す。地図の模様は canvas の画素で描くので、見本（DOM の背景）には同じ形を SVG で描き直す。 */
function bandSwatch(size: number, band: string, opacity: number, path: string, mark: string, strokePx: number): string {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1 1">` +
    `<rect width="1" height="1" fill="${band}" fill-opacity="${opacity}"/>` +
    `<path d="${path}" fill="none" stroke="${mark}" stroke-width="${strokePx / size}" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") left center / auto 100% repeat-x`;
}

/** 一方通行の帯の見本。 */
function oneWayBandSwatch(colors: RegulationColors): string {
  return bandSwatch(
    REGULATION.chevronSpacingPx,
    colors.band,
    REGULATION.bandOpacity,
    chevronPoints(true)
      .map(([x, y], index) => `${index === 0 ? "M" : "L"}${x} ${y}`)
      .join(" "),
    colors.chevron,
    REGULATION.chevronStrokePx,
  );
}

/** 丸の見本の塗り: 一辺1の正方形の SVG の中身`body`を、見本の大きさへ縮めて置く。 */
function circleSwatch(body: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1">${body}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") center / 100% 100% no-repeat`;
}

/** 曲がる所の標識の見本。地図の標識と同じ丸と矢印を、直進だけを通す形で見せる。 */
function turnSignSwatch(colors: RegulationColors): string {
  return circleSwatch(
    `<circle cx="0.5" cy="0.5" r="0.5" fill="${colors.band}"/>` +
      `<path d="${turnArrowPath(["straight"])}" fill="none" stroke="${colors.chevron}" stroke-width="${TURN_ARROW_STROKE}" stroke-linecap="round" stroke-linejoin="round"/>`,
  );
}

/** 白抜きの丸の見本（線の太さ`stroke`は直径に対する割合）。 */
function ringSwatch(color: string, stroke: number): string {
  return circleSwatch(
    `<circle cx="0.5" cy="0.5" r="${0.5 - stroke / 2}" fill="none" stroke="${color}" stroke-width="${stroke}"/>`,
  );
}
