import type { ErrorEvent as MapLibreErrorEvent, Map as MapLibreMap, MapSourceDataEvent, Source } from "maplibre-gl";

type TileCoord = { x: number; y: number; z: number };
type FailedTile = { tileID: { canonical: TileCoord } };

/**
 * 取得に失敗したベクタタイルを、そのソースの中身が替わり始めたとき（`setTiles` 等）に取り直させる。返した関数で外す。
 *
 * MapLibre はソースの中身が替わると、失敗したタイルを読み込み中に戻すが、ベクタタイルではそのとき要求を送らず、タイルは読み込み中の
 * まま残る（`isSourceLoaded` が偽のまま）。中身が替わり始めた知らせ（`sourcedataloading`）の瞬間は、URL は新しくなっていて
 * 読み込み中への戻しはまだなので、ここで取り直しを始めておけば戻されない。ラスタのソースは戻したあとに要求を送るので触らない
 * （失敗したラスタのタイルを`refreshTiles`で取り直すと、描くたびに誤りを出す）。
 */
export function bindErroredTileRetry(map: MapLibreMap): () => void {
  // 記録の鍵はソースの実体。外して同じ id で足し直したソースは別の実体なので、外したソースの記録は引かれずに捨てられる。
  const failedBySource = new WeakMap<Source, Map<string, TileCoord>>();
  const keyOf = ({ x, y, z }: TileCoord) => `${z}/${x}/${y}`;

  function handleError(e: MapLibreErrorEvent) {
    const { sourceId, tile } = e as unknown as { sourceId?: string; tile?: FailedTile };
    const source = sourceId ? map.getSource(sourceId) : undefined;
    if (!source || !tile || source.type !== "vector") return;
    const failed = failedBySource.get(source) ?? new Map<string, TileCoord>();
    failed.set(keyOf(tile.tileID.canonical), tile.tileID.canonical);
    failedBySource.set(source, failed);
  }
  function handleSourceData(e: MapSourceDataEvent) {
    const tile = e.tile as FailedTile | undefined;
    const source = map.getSource(e.sourceId);
    if (tile && source) failedBySource.get(source)?.delete(keyOf(tile.tileID.canonical));
  }
  function handleSourceDataLoading(e: MapSourceDataEvent) {
    const source = map.getSource(e.sourceId);
    const failed = source && failedBySource.get(source);
    if (!source || !failed?.size) return;
    failedBySource.delete(source);
    map.refreshTiles(e.sourceId, [...failed.values()]);
  }

  map.on("error", handleError);
  map.on("sourcedata", handleSourceData);
  map.on("sourcedataloading", handleSourceDataLoading);
  return () => {
    map.off("error", handleError);
    map.off("sourcedata", handleSourceData);
    map.off("sourcedataloading", handleSourceDataLoading);
  };
}
