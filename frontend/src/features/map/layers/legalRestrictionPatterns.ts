import type { MapSceneImage } from "@/features/map/scene/mapScene";
import { drawCanvasIcon } from "@/features/map/layers/sdfIcon";
import palette from "@/types/generated/palette.json";
import { mapDisplay } from "@/types/generated/mapDisplay";

// 通れない道の縞と、一方通行の帯の模様（線に沿って繰り返す絵。`line-pattern`）。模様の線は絵の高さを線の太さへ縮めて描くので、
// 縞と帯は道の幅いっぱいに出る。色と寸法は backend の宣言（`mapDisplay.legalRestriction`・色の表）が持つ。

const LEGAL = mapDisplay.legalRestriction;
/** 絵を細かく描くための画素の倍率（地図へは同じ倍率で登録する）。 */
const PIXEL_RATIO = 2;

export const LEGAL_STRIPE_IMAGE_ID = "legal-restriction-stripe";
export const ONE_WAY_ALONG_IMAGE_ID = "legal-restriction-one-way-along";
export const ONE_WAY_AGAINST_IMAGE_ID = "legal-restriction-one-way-against";
export const SLOW_ZONE_IMAGE_ID = "legal-restriction-slow-zone";

/** 赤白の斜めの縞の1周期（正方形）。 */
function drawStripe(): ImageData {
  const size = LEGAL.stripePeriodPx * PIXEL_RATIO;
  return drawCanvasIcon(size, (ctx) => {
    ctx.fillStyle = palette.semantic.legal_stripe_gap;
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = palette.semantic.legal_stripe;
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

/** 薄い青の帯に白の山形を1つ（正方形）。 */
function drawChevron(along: boolean): ImageData {
  const size = LEGAL.chevronSpacingPx * PIXEL_RATIO;
  return drawCanvasIcon(size, (ctx) => {
    ctx.globalAlpha = LEGAL.bandOpacity;
    ctx.fillStyle = palette.semantic.one_way_band;
    ctx.fillRect(0, 0, size, size);
    ctx.globalAlpha = 1;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = palette.semantic.one_way_chevron;
    ctx.lineWidth = LEGAL.chevronStrokePx * PIXEL_RATIO;
    ctx.beginPath();
    for (const [x, y] of chevronPoints(along)) ctx.lineTo(x * size, y * size);
    ctx.stroke();
  });
}

/** 徐行の帯の、道を横切る二本線の横の位置（一辺1の正方形の中）。縦は帯の端から端の手前まで引く。 */
const SLOW_BAR_XS = [0.3, 0.62] as const;
const SLOW_BAR_INSET = 0.12;

/** 黄の帯に、道を横切る濃い二本線を1組（正方形）。 */
function drawSlowZone(): ImageData {
  const size = LEGAL.slowBarSpacingPx * PIXEL_RATIO;
  return drawCanvasIcon(size, (ctx) => {
    ctx.globalAlpha = LEGAL.slowBandOpacity;
    ctx.fillStyle = palette.semantic.slow_zone_band;
    ctx.fillRect(0, 0, size, size);
    ctx.globalAlpha = 1;
    ctx.lineCap = "round";
    ctx.strokeStyle = palette.semantic.slow_zone_bar;
    ctx.lineWidth = LEGAL.slowBarStrokePx * PIXEL_RATIO;
    ctx.beginPath();
    for (const x of SLOW_BAR_XS) {
      ctx.moveTo(x * size, SLOW_BAR_INSET * size);
      ctx.lineTo(x * size, (1 - SLOW_BAR_INSET) * size);
    }
    ctx.stroke();
  });
}

export const LEGAL_RESTRICTION_IMAGES: readonly MapSceneImage[] = [
  { id: LEGAL_STRIPE_IMAGE_ID, draw: () => ({ data: drawStripe(), options: { pixelRatio: PIXEL_RATIO } }) },
  { id: ONE_WAY_ALONG_IMAGE_ID, draw: () => ({ data: drawChevron(true), options: { pixelRatio: PIXEL_RATIO } }) },
  { id: ONE_WAY_AGAINST_IMAGE_ID, draw: () => ({ data: drawChevron(false), options: { pixelRatio: PIXEL_RATIO } }) },
  { id: SLOW_ZONE_IMAGE_ID, draw: () => ({ data: drawSlowZone(), options: { pixelRatio: PIXEL_RATIO } }) },
];

/** 凡例の見本の塗り（CSS の`background`）。地図の模様と同じ色と形を、見本の高さへ縮めて繰り返す。 */
const STRIPE_HALF = LEGAL.stripePeriodPx / 2;
export const LEGAL_STRIPE_SWATCH = `repeating-linear-gradient(135deg, ${palette.semantic.legal_stripe} 0 ${STRIPE_HALF}px, ${palette.semantic.legal_stripe_gap} ${STRIPE_HALF}px ${LEGAL.stripePeriodPx}px)`;

/** 帯の見本: 一辺`size`の正方形の帯に、線`path`（一辺1の正方形の中の位置で書いた SVG の道）を引いた1周期を、見本の高さへ縮めて
 * 繰り返す。地図の模様は canvas の画素で描くので、見本（DOM の背景）には同じ形を SVG で描き直す。 */
function bandSwatch(size: number, band: string, opacity: number, path: string, mark: string, strokePx: number): string {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1 1">` +
    `<rect width="1" height="1" fill="${band}" fill-opacity="${opacity}"/>` +
    `<path d="${path}" fill="none" stroke="${mark}" stroke-width="${strokePx / size}" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") left center / auto 100% repeat-x`;
}

export const ONE_WAY_BAND_SWATCH = bandSwatch(
  LEGAL.chevronSpacingPx,
  palette.semantic.one_way_band,
  LEGAL.bandOpacity,
  chevronPoints(true)
    .map(([x, y], index) => `${index === 0 ? "M" : "L"}${x} ${y}`)
    .join(" "),
  palette.semantic.one_way_chevron,
  LEGAL.chevronStrokePx,
);

export const SLOW_ZONE_SWATCH = bandSwatch(
  LEGAL.slowBarSpacingPx,
  palette.semantic.slow_zone_band,
  LEGAL.slowBandOpacity,
  SLOW_BAR_XS.map((x) => `M${x} ${SLOW_BAR_INSET} V${1 - SLOW_BAR_INSET}`).join(" "),
  palette.semantic.slow_zone_bar,
  LEGAL.slowBarStrokePx,
);
