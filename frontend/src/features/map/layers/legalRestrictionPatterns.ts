import type { MapSceneImage } from "@/features/map/scene/mapScene";
import { drawCanvasIcon } from "@/features/map/layers/sdfIcon";
import palette from "@/types/generated/palette.json";
import { mapDisplay } from "@/types/generated/mapDisplay";

// 通れない道の縞と、一方通行の帯の模様（線に沿って繰り返す絵。`line-pattern`）。模様の線は絵の高さを線の太さへ縮めて描くので、
// 縞と帯は線の幅いっぱいに出る。寸法は backend の宣言（`mapDisplay.legalRestriction`）が持ち、色は描く側が渡す。

const LEGAL = mapDisplay.legalRestriction;
/** 絵を細かく描くための画素の倍率（地図へは同じ倍率で登録する）。 */
const PIXEL_RATIO = 2;
/** 縞の1周期の半分（px。縞の色と間の色の幅）。 */
const STRIPE_HALF = LEGAL.stripePeriodPx / 2;

/** 縞（縞の色・間の色）と帯（帯の色・山形の色）の色。 */
export type RestrictionColors = {
  readonly stripe: string;
  readonly stripeGap: string;
  readonly band: string;
  readonly chevron: string;
};

/** 斜めの縞の1周期（正方形）。 */
function drawStripe(colors: RestrictionColors): ImageData {
  const size = LEGAL.stripePeriodPx * PIXEL_RATIO;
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
function drawChevron(along: boolean, colors: RestrictionColors): ImageData {
  const size = LEGAL.chevronSpacingPx * PIXEL_RATIO;
  return drawCanvasIcon(size, (ctx) => {
    ctx.globalAlpha = LEGAL.bandOpacity;
    ctx.fillStyle = colors.band;
    ctx.fillRect(0, 0, size, size);
    ctx.globalAlpha = 1;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = colors.chevron;
    ctx.lineWidth = LEGAL.chevronStrokePx * PIXEL_RATIO;
    ctx.beginPath();
    for (const [x, y] of chevronPoints(along)) ctx.lineTo(x * size, y * size);
    ctx.stroke();
  });
}

/** 曲がる所の標識の通れる向き（左・直進・右）。 */
type TurnArrow = (typeof LEGAL.turnSignValues)[keyof typeof LEGAL.turnSignValues][number];

/** 曲がる所の標識の、通れる向きごとの矢印（一辺1の正方形の中の SVG の道。上が入る向き）。矢印は下の端から中心を通って伸び、
 * 丸の縁の近くまで届かせ、矢じりは隣の向きの矢じりと角が離れる大きさにする。 */
const TURN_ARROW_PATHS: Readonly<Record<TurnArrow, string>> = {
  left: "M0.5 0.5 H0.17 M0.27 0.4 L0.17 0.5 L0.27 0.6",
  straight: "M0.5 0.5 V0.17 M0.4 0.27 L0.5 0.17 L0.6 0.27",
  right: "M0.5 0.5 H0.83 M0.73 0.4 L0.83 0.5 L0.73 0.6",
};
/** 矢印の線の太さ（一辺1に対する割合）。 */
const TURN_ARROW_STROKE = 0.12;

/** 曲がる所の標識の絵の id の頭。続けて標識の値（`turnSignValues`の鍵）を書く。 */
export const TURN_SIGN_IMAGE_PREFIX = "legal-restriction-turn-sign-";

function turnArrowPath(kinds: readonly TurnArrow[]): string {
  return ["M0.5 0.84 V0.5", ...kinds.map((kind) => TURN_ARROW_PATHS[kind])].join(" ");
}

/** 青い丸に、通れる向き`kinds`の白い矢印（正方形）。 */
function drawTurnSign(kinds: readonly TurnArrow[]): ImageData {
  const size = LEGAL.turnSignSizePx * PIXEL_RATIO;
  return drawCanvasIcon(size, (ctx) => {
    ctx.scale(size, size);
    ctx.fillStyle = palette.semantic.one_way_band;
    ctx.beginPath();
    ctx.arc(0.5, 0.5, 0.5, 0, 2 * Math.PI);
    ctx.fill();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = palette.semantic.one_way_chevron;
    ctx.lineWidth = TURN_ARROW_STROKE;
    ctx.stroke(new Path2D(turnArrowPath(kinds)));
  });
}

/** 縞と帯を色`colors`で描いた絵（id は`prefix`から作る）と、縞・帯の向きごとの絵の id と、凡例の見本。 */
export function restrictionPatterns(prefix: string, colors: RestrictionColors) {
  const ids = { stripe: `${prefix}-stripe`, along: `${prefix}-one-way-along`, against: `${prefix}-one-way-against` };
  const images: readonly MapSceneImage[] = [
    { id: ids.stripe, draw: () => ({ data: drawStripe(colors), options: { pixelRatio: PIXEL_RATIO } }) },
    { id: ids.along, draw: () => ({ data: drawChevron(true, colors), options: { pixelRatio: PIXEL_RATIO } }) },
    { id: ids.against, draw: () => ({ data: drawChevron(false, colors), options: { pixelRatio: PIXEL_RATIO } }) },
  ];
  return { ids, images, swatches: { stripe: stripeSwatch(colors), band: oneWayBandSwatch(colors) } };
}

/** ルートが守る規制の層の縞と帯。 */
export const LEGAL_PATTERNS = restrictionPatterns("legal-restriction", {
  stripe: palette.semantic.legal_stripe,
  stripeGap: palette.semantic.legal_stripe_gap,
  band: palette.semantic.one_way_band,
  chevron: palette.semantic.one_way_chevron,
});

export const LEGAL_RESTRICTION_IMAGES: readonly MapSceneImage[] = [
  ...LEGAL_PATTERNS.images,
  ...Object.entries(LEGAL.turnSignValues).map(([value, kinds]) => ({
    id: `${TURN_SIGN_IMAGE_PREFIX}${value}`,
    draw: () => ({ data: drawTurnSign(kinds), options: { pixelRatio: PIXEL_RATIO } }),
  })),
];

/** 凡例の見本の塗り（CSS の`background`）。地図の模様と同じ色と形を、見本の高さへ縮めて繰り返す。 */
function stripeSwatch(colors: RestrictionColors): string {
  return `repeating-linear-gradient(135deg, ${colors.stripe} 0 ${STRIPE_HALF}px, ${colors.stripeGap} ${STRIPE_HALF}px ${LEGAL.stripePeriodPx}px)`;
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
function oneWayBandSwatch(colors: RestrictionColors): string {
  return bandSwatch(
    LEGAL.chevronSpacingPx,
    colors.band,
    LEGAL.bandOpacity,
    chevronPoints(true)
      .map(([x, y], index) => `${index === 0 ? "M" : "L"}${x} ${y}`)
      .join(" "),
    colors.chevron,
    LEGAL.chevronStrokePx,
  );
}

/** 曲がる所の標識の見本（CSS の`background`）。地図の標識と同じ青い丸と矢印を、直進だけを通す形で見せる。 */
export const TURN_SIGN_SWATCH = (() => {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1">` +
    `<circle cx="0.5" cy="0.5" r="0.5" fill="${palette.semantic.one_way_band}"/>` +
    `<path d="${turnArrowPath(["straight"])}" fill="none" stroke="${palette.semantic.one_way_chevron}" stroke-width="${TURN_ARROW_STROKE}" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") center / 100% 100% no-repeat`;
})();
