// @vitest-environment node
/**
 * `lib/mapOverlayEdges.ts: overlayDepths`——地図に重ねた部品が、地図の各辺からどこまで覆うか。地図を寄せる・収めるときは
 * 辺に沿って半分以上を覆う部品だけを数え、小窓を置くときは全部を数える。
 *
 * 部品の箱は、スマホ（390×844）で地図（上に33pxのヘッダー）に重ねた部品を測った値に合わせる。
 */
import { describe, expect, it } from "vitest";

import { overlayDepths, type MapOverlay } from "./mapOverlayEdges";

const CANVAS = { left: 0, top: 33, right: 390, bottom: 844 };
/** 地図の縦の半分の高さ。 */
const HALF_HEIGHT = (CANVAS.bottom - CANVAS.top) / 2;

/** 右の辺に沿う幅44pxの列で、上から`height`の高さのもの。 */
function rightColumn(height: number): MapOverlay {
  return { edge: "right", rect: { left: 336, right: 380, top: 43, bottom: 43 + height } };
}

describe("overlayDepths", () => {
  it.each([
    {
      name: "右のボタンの列（縦の半分に届かない）",
      overlay: rightColumn(HALF_HEIGHT - 1),
      camera: {},
      popup: { right: 54 },
    },
    {
      name: "右の辺の縦の半分を覆う列",
      overlay: rightColumn(HALF_HEIGHT),
      camera: { right: 54 },
      popup: { right: 54 },
    },
    {
      name: "左上の列（横の半分に届かない）",
      overlay: { edge: "top", rect: { left: 12, right: 56, top: 45, bottom: 81 } } satisfies MapOverlay,
      camera: {},
      popup: { top: 48 },
    },
    {
      name: "下の板（横幅いっぱい）",
      overlay: { edge: "bottom", rect: { left: 0, right: 390, top: 541, bottom: 844 } } satisfies MapOverlay,
      camera: { bottom: 303 },
      popup: { bottom: 303 },
    },
  ])("$name: 寄せるときは $camera、小窓は $popup を覆うと数える", ({ overlay, camera, popup }) => {
    expect(overlayDepths(CANVAS, [overlay], true)).toEqual(camera);
    expect(overlayDepths(CANVAS, [overlay], false)).toEqual(popup);
  });

  it("同じ辺の部品がいくつもあれば、いちばん深く覆うものの幅を取る", () => {
    const lensRow: MapOverlay = { edge: "top", rect: { left: 0, right: 390, top: 45, bottom: 125 } };
    const menuButton: MapOverlay = { edge: "top", rect: { left: 0, right: 390, top: 45, bottom: 81 } };
    expect(overlayDepths(CANVAS, [menuButton, lensRow], true)).toEqual({ top: 92 });
  });
});
