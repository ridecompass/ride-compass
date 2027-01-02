import { translate } from "@/i18n/config";
import type { Coordinates } from "@/types/route";
import { backendApi, getOptions, requestApi } from "@/lib/apiClient";

function weatherOptions(category: string, errorLabel: string) {
  return getOptions({ category, errorLabel });
}

/** 地点1つを問い合わせる項目。 */
function atPoint(point: Coordinates) {
  return { params: { query: { latitude: point.latitude, longitude: point.longitude } } };
}

export const getAmedasObservation = (point: Coordinates) =>
  requestApi(
    (init) => backendApi.GET("/api/weather/amedas", { ...atPoint(point), ...init }),
    weatherOptions("api:amedas", translate("conditions.api.amedas")),
  );

/** 地点に最も近いMSMの格子点の、今日と明日の1時間ごとの気温・降水量（格子点の値のまま）と格子点の位置。 */
export const getGridPointHours = (point: Coordinates) =>
  requestApi(
    (init) => backendApi.GET("/api/weather", { ...atPoint(point), ...init }),
    weatherOptions("api:gridPointHours", translate("conditions.api.gridPointHours")),
  );

/** 地点が入る地域の、気象庁の予報（天気・風・降水確率）と注意報級の時間帯。 */
export const getAreaForecast = (point: Coordinates) =>
  requestApi(
    (init) => backendApi.GET("/api/weather/area-forecast", { ...atPoint(point), ...init }),
    weatherOptions("api:areaForecast", translate("conditions.api.areaForecast")),
  );

export const getWeatherWarnings = (point: Coordinates) =>
  requestApi(
    (init) => backendApi.GET("/api/weather/warnings", { ...atPoint(point), ...init }),
    weatherOptions("api:weatherWarnings", translate("conditions.api.warnings")),
  );

export const getWbgtStatus = (point: Coordinates) =>
  requestApi(
    (init) => backendApi.GET("/api/weather/wbgt", { ...atPoint(point), ...init }),
    weatherOptions("api:wbgt", translate("conditions.api.wbgt")),
  );

export const getFloodForecasts = (point: Coordinates) =>
  requestApi(
    (init) => backendApi.GET("/api/weather/flood-forecast", { ...atPoint(point), ...init }),
    weatherOptions("api:floodForecast", translate("conditions.api.flood")),
  );

/** ルートを通る順に並べた点から、通る区域ごとの警報級の時系列の段（気象庁のコマのまま）。通過は点の番号で返る。 */
export const getRouteWarningTimeline = (points: readonly Coordinates[]) =>
  requestApi(
    (init) => backendApi.POST("/api/weather/route-warning-timeline", { body: { points: [...points] }, ...init }),
    {
      ...weatherOptions("api:routeWarningTimeline", translate("conditions.api.routeWarningTimeline")),
      successMeta: (data) => ({ points: points.length, areas: data.areas.length }),
    },
  );

export interface Bbox {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}

/** 表示範囲の中のMSMの格子点の、時刻ごとの風と降水。格子点が多い範囲ではbackendが格子点を同じ間隔おきに間引く。 */
export const getMsmGrid = (bbox: Bbox) =>
  requestApi(
    (init) =>
      backendApi.GET("/api/weather/msm-grid", {
        params: { query: { min_lon: bbox.minLon, min_lat: bbox.minLat, max_lon: bbox.maxLon, max_lat: bbox.maxLat } },
        ...init,
      }),
    {
      ...weatherOptions("api:msmGrid", translate("conditions.api.msmGrid")),
      successMeta: (data) => ({ points: data.points.length }),
    },
  );

/** JMAの動的タイルの在否。取れなくても呼ぶ側は間引きが効かないだけで表示は成り立つ。 */
export const fetchJmaTileIndex = () =>
  requestApi(
    (init) => backendApi.GET("/api/jma-tile-index", init),
    weatherOptions("api:jma-tile-index", translate("conditions.api.jmaTileIndex")),
  );
