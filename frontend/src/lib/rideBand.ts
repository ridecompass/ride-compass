import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import type { Coordinates, RideBand } from "@/types/route";

/** 走る向きを逆にした、走りたい所。 */
export const reversedBand = (band: RideBand): RideBand => ({ ...band, path: [...band.path].reverse() });

/** 走りたい所の線を、backend が受ける点の数まで等間隔に間引く（始まりと終わりは残す）。 */
export function thinnedBandPath(path: Coordinates[]): Coordinates[] {
  const max = routeGenerateConfig.max_ride_band_points;
  if (path.length <= max) return path;
  return Array.from({ length: max }, (_, i) => path[Math.round((i * (path.length - 1)) / (max - 1))]);
}
