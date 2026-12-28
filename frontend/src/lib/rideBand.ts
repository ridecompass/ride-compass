import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import type { Coordinates, RideBand } from "@/types/route";

/** 走る向きを逆にした、走りたい所。 */
const reversedBand = (band: RideBand): RideBand => ({ ...band, path: [...band.path].reverse() });

/** 描いた帯の並び（描いた順）を直す操作。`change`へ、今の並びから次の並びを作る手続きを渡す。番号は0から数える。 */
export const bandListEdits = (change: (next: (bands: readonly RideBand[]) => readonly RideBand[]) => void) => ({
  /** 描ける本数（backend が受ける印の数）を超えて描いた帯は足さない。 */
  onDrawn: (band: RideBand) =>
    change((bands) => (bands.length >= routeGenerateConfig.max_map_marks ? bands : [...bands, band])),
  onReverse: (index: number) => change((bands) => bands.map((band, i) => (i === index ? reversedBand(band) : band))),
  onRemove: (index: number) => change((bands) => bands.filter((_, i) => i !== index)),
  /** 最後の帯を消す。 */
  onUndo: () => change((bands) => bands.slice(0, -1)),
  onClear: () => change(() => []),
});

/** 走りたい所の線を、backend が受ける点の数まで等間隔に間引く（始まりと終わりは残す）。 */
export function thinnedBandPath(path: Coordinates[]): Coordinates[] {
  const max = routeGenerateConfig.max_ride_band_points;
  if (path.length <= max) return path;
  return Array.from({ length: max }, (_, i) => path[Math.round((i * (path.length - 1)) / (max - 1))]);
}
