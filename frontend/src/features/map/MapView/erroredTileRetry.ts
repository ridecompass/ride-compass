import type { ErrorEvent as MapLibreErrorEvent, Map as MapLibreMap, MapSourceDataEvent } from "maplibre-gl";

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
  const failedBySource = new Map<string, Map<string, TileCoord>>();
  const keyOf = ({ x, y, z }: TileCoord) => `${z}/${x}/${y}`;

  function handleError(e: MapLibreErrorEvent) {
    const { sourceId, tile } = e as unknown as { sourceId?: string; tile?: FailedTile };
    if (!sourceId || !tile || map.getSource(sourceId)?.type !== "vector") return;
    const failed = failedBySource.get(sourceId) ?? new Map<string, TileCoord>();
    failed.set(keyOf(tile.tileID.canonical), tile.tileID.canonical);
    failedBySource.set(sourceId, failed);
  }
  function handleSourceData(e: MapSourceDataEvent) {
    const tile = e.tile as FailedTile | undefined;
    if (tile) failedBySource.get(e.sourceId)?.delete(keyOf(tile.tileID.canonical));
  }
  function handleSourceDataLoading(e: MapSourceDataEvent) {
    const failed = failedBySource.get(e.sourceId);
    if (!failed?.size) return;
    failedBySource.delete(e.sourceId);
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
