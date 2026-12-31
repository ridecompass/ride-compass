// 地図へ登録する絵のCanvas 2D描画の土台。

/** 地図へ登録する絵の画素の細かさ（画面の1pxあたり）。絵はこの倍率で描き、地図へも同じ倍率で登録する——高精細の画面でも絵がにじまない。 */
export const ICON_PIXEL_RATIO = 2;

/** 1辺`sizePx`の正方形に`draw`で描いた絵を、MapLibreへ渡す画素にする。canvasの2D描画が使えなければ投げる。 */
export function drawCanvasIcon(sizePx: number, draw: (ctx: CanvasRenderingContext2D) => void): ImageData {
  const canvas = document.createElement("canvas");
  canvas.width = sizePx;
  canvas.height = sizePx;
  // 描いた画素を読み出すので、読み出しの速い（GPU を待たない）canvas を求める。
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("canvasの2D描画が使えない");
  draw(ctx);
  return ctx.getImageData(0, 0, sizePx, sizePx);
}
