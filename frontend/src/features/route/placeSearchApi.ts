import { translate } from "@/i18n/config";
import { backendApi, getOptions, requestApi } from "@/lib/apiClient";
import type { Coordinates, PlaceCandidate } from "@/types/route";

/** 文字列から地点の候補を引く。施設は`near`に近い順に並ぶ。対象範囲を読めない等で使えないときは、backendの文（「対象範囲を読めませんでした」）で投げる。 */
export async function searchPlaces(query: string, near: Coordinates): Promise<PlaceCandidate[]> {
  const data = await requestApi(
    (init) =>
      backendApi.GET("/api/place-search", {
        params: { query: { q: query, latitude: near.latitude, longitude: near.longitude } },
        ...init,
      }),
    getOptions({ category: "api:placeSearch", errorLabel: translate("route.search.errorLabel") }),
  );
  return data.candidates;
}

/** 置いた位置の辺り（市区町村から字・丁目まで）。名前のある境界の外ならnull。 */
export async function areaAt(point: Coordinates): Promise<string | null> {
  const data = await requestApi(
    (init) =>
      backendApi.GET("/api/place-area", {
        params: { query: { latitude: point.latitude, longitude: point.longitude } },
        ...init,
      }),
    getOptions({ category: "api:placeArea", errorLabel: translate("route.search.areaErrorLabel") }),
  );
  return data.area;
}
