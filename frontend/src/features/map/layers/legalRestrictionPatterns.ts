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

export const LEGAL_RESTRICTION_IMAGES: readonly MapSceneImage[] = [
  { id: LEGAL_STRIPE_IMAGE_ID, draw: () => ({ data: drawStripe(), options: { pixelRatio: PIXEL_RATIO } }) },
  { id: ONE_WAY_ALONG_IMAGE_ID, draw: () => ({ data: drawChevron(true), options: { pixelRatio: PIXEL_RATIO } }) },
  { id: ONE_WAY_AGAINST_IMAGE_ID, draw: () => ({ data: drawChevron(false), options: { pixelRatio: PIXEL_RATIO } }) },
];

/** 凡例の見本の塗り（CSS の`background`）。地図の模様と同じ色と形を、見本の高さへ縮めて繰り返す。 */
const STRIPE_HALF = LEGAL.stripePeriodPx / 2;
export const LEGAL_STRIPE_SWATCH = `repeating-linear-gradient(135deg, ${palette.semantic.legal_stripe} 0 ${STRIPE_HALF}px, ${palette.semantic.legal_stripe_gap} ${STRIPE_HALF}px ${LEGAL.stripePeriodPx}px)`;

const CHEVRON_SVG_SIZE = LEGAL.chevronSpacingPx;
const chevronPath = chevronPoints(true)
  .map(([x, y], index) => `${index === 0 ? "M" : "L"}${x * CHEVRON_SVG_SIZE} ${y * CHEVRON_SVG_SIZE}`)
  .join(" ");
const chevronSvg =
  `<svg xmlns="http://www.w3.org/2000/svg" width="${CHEVRON_SVG_SIZE}" height="${CHEVRON_SVG_SIZE}">` +
  `<rect width="${CHEVRON_SVG_SIZE}" height="${CHEVRON_SVG_SIZE}" fill="${palette.semantic.one_way_band}" fill-opacity="${LEGAL.bandOpacity}"/>` +
  `<path d="${chevronPath}" fill="none" stroke="${palette.semantic.one_way_chevron}" stroke-width="${LEGAL.chevronStrokePx}" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
export const ONE_WAY_BAND_SWATCH = `url("data:image/svg+xml,${encodeURIComponent(chevronSvg)}") left center / auto 100% repeat-x`;
