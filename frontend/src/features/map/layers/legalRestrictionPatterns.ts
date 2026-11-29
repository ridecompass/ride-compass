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

/** 薄い青の帯に白の山形を1つ（正方形）。`along`なら線の進む向き（絵の右）を、そうでなければ逆を指す。 */
function drawChevron(along: boolean): ImageData {
  const size = LEGAL.chevronSpacingPx * PIXEL_RATIO;
  return drawCanvasIcon(size, (ctx) => {
    ctx.globalAlpha = LEGAL.bandOpacity;
    ctx.fillStyle = palette.semantic.one_way_band;
    ctx.fillRect(0, 0, size, size);
    ctx.globalAlpha = 1;
    const [tail, tip] = along ? [size * 0.3, size * 0.68] : [size * 0.7, size * 0.32];
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = palette.semantic.one_way_chevron;
    ctx.lineWidth = LEGAL.chevronStrokePx * PIXEL_RATIO;
    ctx.beginPath();
    ctx.moveTo(tail, size * 0.15);
    ctx.lineTo(tip, size / 2);
    ctx.lineTo(tail, size * 0.85);
    ctx.stroke();
  });
}

export const LEGAL_RESTRICTION_IMAGES: readonly MapSceneImage[] = [
  { id: LEGAL_STRIPE_IMAGE_ID, draw: () => ({ data: drawStripe(), options: { pixelRatio: PIXEL_RATIO } }) },
  { id: ONE_WAY_ALONG_IMAGE_ID, draw: () => ({ data: drawChevron(true), options: { pixelRatio: PIXEL_RATIO } }) },
  { id: ONE_WAY_AGAINST_IMAGE_ID, draw: () => ({ data: drawChevron(false), options: { pixelRatio: PIXEL_RATIO } }) },
];
