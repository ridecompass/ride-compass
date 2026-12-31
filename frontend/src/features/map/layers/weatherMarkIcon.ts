// 天気の印（風の矢印・落雷）の、地図へ登録する画素。部品の列は見本（`components/WeatherMarkSwatch/WeatherMarkSwatch.tsx: weatherMarkParts`）と
// 同じ関数から取る。縁まで色を描き込んだ絵（`sdf`でない）にする——SDFの縁（`icon-halo`）は1色しか持てず、白い縁の外の暗い細線を描けない。
// 縁を別のレイヤーに描くと、衝突の間引きが主のレイヤーとずれる（docs/modules/frontend/dynamic-weather-layers.md）。

import type { IconPart } from "@/components/PointIconSwatch/PointIconSwatch";
import { WEATHER_MARK_CANVAS } from "@/components/WeatherMarkSwatch/WeatherMarkSwatch";
import { drawIconPart } from "@/features/map/layers/pointIcon";
import { drawCanvasIcon } from "@/features/map/layers/canvasIcon";
import { WEATHER_MARK_FRAME } from "@/lib/mapDisplay/weatherMarks";
import type { MapSceneImageOptions } from "@/features/map/scene/mapScene";

/** 地図へ登録する画素の細かさ（画面の1pxあたり）。画面の細かさに合わせる——細かく描いて地図で大きく縮めると、地図ライブラリの縮め方が
 * 粗いので線の縁がジグザグになる。 */
function pixelRatio(): number {
  return Math.max(1, Math.round(globalThis.devicePixelRatio ?? 1));
}

/** 形の線の座標の一辺（`WEATHER_MARK_FRAME`）を`framePx`で描いたときの、余白を含めた絵の一辺（画面のpx）。 */
export function weatherMarkIconSizePx(framePx: number): number {
  return (framePx * WEATHER_MARK_CANVAS) / WEATHER_MARK_FRAME;
}

/** 印の部品`parts`（`WeatherMarkSwatch.tsx`の`weatherMarkParts`・`hazardBadgeParts`）を、形の線の座標の一辺を`framePx`（画面のpx）に
 * して描く。canvasの2D描画が使えなければ投げる。 */
export function drawWeatherMarkIcon(
  parts: readonly IconPart[],
  framePx: number,
): { readonly data: ImageData; readonly options: MapSceneImageOptions } {
  const ratio = pixelRatio();
  const sizePx = Math.round(weatherMarkIconSizePx(framePx) * ratio);
  const data = drawCanvasIcon(sizePx, (ctx) => {
    ctx.scale(sizePx / WEATHER_MARK_CANVAS, sizePx / WEATHER_MARK_CANVAS);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const part of parts) drawIconPart(ctx, part);
  });
  return { data, options: { pixelRatio: ratio } };
}
