// 地図のスタイルの補間の式（`interpolate`）を、地図の外（画面の寸法・式を組み直す所）で値へ当てる。

/** 補間の区切り。`base`は指数の補間の底（1なら線形）、`stops`は入力の昇順の`[入力, 値]`。 */
export type Stops = { readonly base: number; readonly stops: readonly (readonly [number, number])[] };

/** 区切り`stops`の底`base`の補間の、入力`x`での値（区切りの外と数でない入力は端の値。地図のライブラリの補間と同じ式）。式の評価器
 * （`@maplibre/maplibre-gl-style-spec`）は開発の依存にしか無く、画面に積むと地図のライブラリの中身と二重になるので自前で持つ。 */
export function valueAt({ base, stops }: Stops, x: number): number {
  const [first, last] = [stops[0], stops[stops.length - 1]];
  if (x <= first[0]) return first[1];
  if (!(x < last[0])) return last[1];
  const upper = stops.findIndex(([at]) => at >= x);
  const [x0, v0] = stops[upper - 1];
  const [x1, v1] = stops[upper];
  const t = base === 1 ? (x - x0) / (x1 - x0) : (base ** (x - x0) - 1) / (base ** (x1 - x0) - 1);
  return v0 + (v1 - v0) * t;
}
