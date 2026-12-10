import { translate } from "@/i18n/config";

const FACING_CONE_ATTRIBUTE = "data-facing-cone";
const SVG_NS = "http://www.w3.org/2000/svg";

/** 現在地の印の要素: 青い点と白い縁、上（北）へ開いた扇形。色はテーマの強調色に従う。 */
export function createLocationMark(): HTMLElement {
  const element = document.createElement("div");
  element.setAttribute("role", "img");
  element.setAttribute("aria-label", translate("common.here"));
  element.style.pointerEvents = "none";
  // 出発地の印は出発地が変わるたびに作り直されて後ろの順に並ぶので、重なり順で常に上に描く（出発地にいる間も現在地が見える）。
  element.style.zIndex = "1";
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "-32 -32 64 64");
  svg.setAttribute("width", "64");
  svg.setAttribute("height", "64");
  svg.setAttribute("aria-hidden", "true");
  const cone = document.createElementNS(SVG_NS, "path");
  cone.setAttribute(FACING_CONE_ATTRIBUTE, "");
  cone.setAttribute("d", "M0 0 L-13 -29 A32 32 0 0 1 13 -29 Z");
  cone.setAttribute("style", "fill: var(--color-accent); opacity: 0.35");
  cone.setAttribute("visibility", "hidden");
  const dot = document.createElementNS(SVG_NS, "circle");
  dot.setAttribute("r", "8");
  dot.setAttribute("style", "fill: var(--color-accent); stroke: #fff; stroke-width: 3");
  svg.append(cone, dot);
  element.append(svg);
  return element;
}

/** 現在地の印（`createLocationMark`）の、スマホが向いている方角の扇形。 */
export function facingConeOf(mark: HTMLElement): SVGElement | null {
  return mark.querySelector<SVGElement>(`[${FACING_CONE_ATTRIBUTE}]`);
}
