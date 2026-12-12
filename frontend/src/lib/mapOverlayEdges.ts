/** 地図キャンバスの上に重なるUIで覆われている辺ごとの高さ(px)。 */
export interface RouteFitObscuredPx {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
}

type Edge = keyof RouteFitObscuredPx;

/** 画面の上の箱の四辺（px）。 */
export type ScreenRect = Pick<DOMRect, "left" | "right" | "top" | "bottom">;

/** 地図の上に重ねた部品の1つ: 印の辺と、画面の上の箱。 */
export interface MapOverlay {
  edge: Edge;
  rect: ScreenRect;
}

const MAP_OVERLAY_EDGE_ATTRIBUTE = "data-map-overlay-edge";

/** 辺に沿ってこの割合以上を覆う部品を、辺の全長を覆う帯（板・上の段）とみなす。 */
const SPANNING_SHARE = 0.5;

/** 地図の上に重ねる部品へ付ける印。ルートを地図へ収めるとき・地点へ寄せるとき、この部品が`edge`の辺から覆う幅を避ける。 */
export function mapOverlayEdge(edge: Edge): { [MAP_OVERLAY_EDGE_ATTRIBUTE]: Edge } {
  return { [MAP_OVERLAY_EDGE_ATTRIBUTE]: edge };
}

/** 印の付いた部品の今の箱。大きさの無い（隠れている）部品は除く。 */
export function mapOverlays(): MapOverlay[] {
  const overlays: MapOverlay[] = [];
  for (const element of document.querySelectorAll(`[${MAP_OVERLAY_EDGE_ATTRIBUTE}]`)) {
    const edge = element.getAttribute(MAP_OVERLAY_EDGE_ATTRIBUTE);
    if (edge !== "left" && edge !== "right" && edge !== "top" && edge !== "bottom") continue;
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    overlays.push({ edge, rect });
  }
  return overlays;
}

/**
 * 部品`overlays`が、地図`canvas`の各辺から内側へどこまで覆っているか(px)。`spanningOnly`なら、辺に沿って半分以上を覆う部品だけを
 * 数え、辺の一部しか覆わない部品（ボタンの列）は数えない。
 */
export function overlayDepths(
  canvas: ScreenRect,
  overlays: readonly MapOverlay[],
  spanningOnly: boolean,
): RouteFitObscuredPx {
  const obscured: RouteFitObscuredPx = {};
  for (const { edge, rect } of overlays) {
    const across = edge === "left" || edge === "right";
    const share = across
      ? (rect.bottom - rect.top) / (canvas.bottom - canvas.top)
      : (rect.right - rect.left) / (canvas.right - canvas.left);
    if (spanningOnly && share < SPANNING_SHARE) continue;
    const depth: Record<Edge, number> = {
      left: rect.right - canvas.left,
      right: canvas.right - rect.left,
      top: rect.bottom - canvas.top,
      bottom: canvas.bottom - rect.top,
    };
    obscured[edge] = Math.max(obscured[edge] ?? 0, depth[edge]);
  }
  return obscured;
}
