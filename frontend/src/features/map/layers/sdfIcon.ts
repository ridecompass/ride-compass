// 地図の記号に使う単色シルエットのCanvas 2D描画。どの絵も`sdf: true`で登録し、色は
// icon-colorで付けるため、塗りは白で固定する。

/** 地図へ登録する絵の画素の細かさ（画面の1pxあたり）。絵はこの倍率で描き、地図へも同じ倍率で登録する——高精細の画面でも絵がにじまない。 */
export const ICON_PIXEL_RATIO = 2;

/** 1辺`sizePx`の正方形に`draw`で描いた絵を、MapLibreへ渡す画素にする。canvasの2D描画が使えなければ投げる。 */
export function drawCanvasIcon(sizePx: number, draw: (ctx: CanvasRenderingContext2D) => void): ImageData {
  const canvas = document.createElement("canvas");
  canvas.width = sizePx;
  canvas.height = sizePx;
  // 画素を読み出すので、GPU で描く canvas にしない（GPU で描くと、読み出しのたびに地図の描画で混んだ GPU を待つ）。
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("canvasの2D描画が使えない");
  draw(ctx);
  return ctx.getImageData(0, 0, sizePx, sizePx);
}

/** 白で塗る単色シルエット（`drawCanvasIcon`の塗りを白に決めたもの）。 */
export function drawSdfIcon(sizePx: number, draw: (ctx: CanvasRenderingContext2D) => void): ImageData {
  return drawCanvasIcon(sizePx, (ctx) => {
    ctx.fillStyle = "#ffffff";
    draw(ctx);
  });
}
