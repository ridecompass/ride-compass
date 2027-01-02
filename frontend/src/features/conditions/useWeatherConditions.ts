"use client";

import { keepPreviousData, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import { getQueryClient } from "@/lib/queryClient";
import { noteRideTrackForecast } from "@/lib/rideTrack";
import { leftTheArea } from "@/lib/validArea";
import { SECOND_MS } from "@/lib/duration";
import {
  getAmedasObservation,
  getAreaForecast,
  getFloodForecasts,
  getGridPointHours,
  getWbgtStatus,
  getRouteWarningTimeline,
  getWeatherWarnings,
} from "@/services/weatherApi";
import { routePointsEvery, type RouteSegmentShape } from "@/lib/routeDistance";
import { additionsNote, routeWarningTimelineItems } from "@/features/conditions/routeWarningTimeline";
import refreshIntervals from "@/types/generated/refresh-intervals.json";
import type { Coordinates } from "@/types/route";
import type { AmedasObservation, AreaForecast, GridPointHours, ValidArea } from "@/types/weather";
import type { WarningBadgeItem } from "@/features/conditions/WarningBadge/WarningBadge";
import type { FetchFailure } from "@/types/fetchFailure";

interface UseWeatherConditionsResult {
  /** 最寄りのアメダスの実測（常設のヘッダー）。 */
  amedas: AmedasObservation | null;
  amedasError: string | null;
  /** 近くの格子点の今日と明日の値と、地域の予報（ヘッダーから開くパネル）。取り直しに失敗しても前の値を残す。 */
  gridPointHours: GridPointHours | null;
  gridPointHoursError: string | null;
  /** どの地域にも入らない地点（遠い海上）では、失敗していなくてもnull。 */
  areaForecast: AreaForecast | null;
  areaForecastError: string | null;
  /** 警報・注意報・暑さ指数・河川氾濫予報のバッジ。 */
  warningBadgeItems: WarningBadgeItem[];
  /** 警告の取得に失敗した出所。 */
  warningFetchFailures: FetchFailure[];
}

interface LocationFetchState<T> {
  data: T | null;
  error: string | null;
}

const validArea = (data: { valid_area?: ValidArea | null }) => data.valid_area;

// 一定の間隔で取り直す（間隔はアメダスの更新に合わせる。警報は随時更新。一度きりだと、一時の失敗も残り続ける）。
const WEATHER_REFRESH_INTERVAL_MS = refreshIntervals.amedas_seconds * SECOND_MS;

// ルートの上に点を置く間隔（km）。区域（市町村）の境を通る所は、この幅でしか見分けない。
const ROUTE_POINT_STEP_KM = 0.25;

/** 警報級の時系列を読むルート。`clock`はルートの上の距離を通る時刻（ms）、`fromKm`より手前（もう走った所）は見ない。 */
export interface WarningRoute {
  segments: readonly RouteSegmentShape[];
  clock: (km: number) => number;
  fromKm: number;
}

/** 取得の失敗の文。値の無いまま取り直すと、取得の仕組みは失敗を消して「読み込み中」へ戻すので、取り直しが決着するまで
 * 直前の失敗を持つ（消すと、間隔ごとに失敗の印が消えて回復したように見える）。 */
function useHeldFailure({ error, status, fetchStatus }: Pick<UseQueryResult, "error" | "status" | "fetchStatus">) {
  const failure = error?.message ?? null;
  const [held, setHeld] = useState<string | null>(null);
  if (fetchStatus === "idle" && held !== failure) setHeld(failure);
  return status === "pending" ? held : failure;
}

/** 位置が決まるまで待ち、位置が変わるたびに取り直す。位置を変えて取り直している間と、取り直しに失敗した後は前の値を
 * 残し、失敗には`error`を添える（消したい呼ぶ側は`error`を見て自分で落とす）。`key`は取得の種類の名前（同じ位置の
 * 同じ種類は画面をまたいで1つの取得を共有する）。
 *
 * 走行中（`following`がある）は、位置が届くたびには取り直さない（backend の回数の制限に当たる）。取る地点を今の位置へ
 * 動かすのは、値に添えられた範囲（`areaOf`）を出たときだけで、間隔ごとの取り直しはその時の今の位置で取る。範囲の無い
 * 種類は、間隔ごとにだけ今の位置で取る。 */
function useLocationFetch<T>(
  key: string,
  fetcher: (location: Coordinates) => Promise<T>,
  location: Coordinates,
  originLocated: boolean,
  following: Coordinates | null,
  areaOf: (data: T) => ValidArea | null | undefined = () => null,
): LocationFetchState<T> {
  // 走行中の取得の鍵にする地点。範囲を出るまで動かさない。
  const [anchor, setAnchor] = useState<Coordinates | null>(null);
  const riding = following !== null;
  const point = riding ? (anchor ?? following) : location;
  const { data, error, status, fetchStatus, isPlaceholderData } = useQuery(
    {
      // 走行中は鍵の地点と取る地点（間隔ごとの今の位置）が違うので、ふだんの取得と鍵を分ける。
      queryKey: ["location-weather", key, riding ? "following" : "fixed", point.latitude, point.longitude],
      queryFn: async () => {
        const at = following ?? location;
        return { at, value: await fetcher(at) };
      },
      enabled: riding || originLocated,
      placeholderData: keepPreviousData,
      refetchInterval: WEATHER_REFRESH_INTERVAL_MS,
    },
    getQueryClient(),
  );
  // 取る地点は描画の中で決め直す（範囲を出たら今の位置へ。走っていなければ持たない）。地点を動かして取り直している間に
  // 残る前の値（前の地点の範囲）では決めない——決めると、新しい値が届くまで位置が届くたびに地点を動かす。
  const area = data && !isPlaceholderData ? areaOf(data.value) : null;
  if (!riding) {
    if (anchor !== null) setAnchor(null);
  } else if (anchor === null || (data && area && leftTheArea(area, data.at, following))) {
    setAnchor(following);
  }
  return { data: data?.value ?? null, error: useHeldFailure({ error, status, fetchStatus }) };
}

/** ルートを通る時刻に当たる、警報級の時系列の注意報級の時間帯。ルートの形が変わるたびと、間隔ごとに取り直す。 */
function useRouteWarningTimeline(route: WarningRoute | null): {
  data: Awaited<ReturnType<typeof getRouteWarningTimeline>> | undefined;
  items: WarningBadgeItem[];
  error: string | null;
} {
  const segments = route?.segments;
  const sampled = useMemo(() => (segments ? routePointsEvery(segments, ROUTE_POINT_STEP_KM) : []), [segments]);
  const pointsKey = useMemo(
    () => sampled.map(({ point }) => `${point.latitude},${point.longitude}`).join(";"),
    [sampled],
  );
  const query = useQuery(
    {
      queryKey: ["route-warning-timeline", pointsKey],
      queryFn: () => getRouteWarningTimeline(sampled.map(({ point }) => point)),
      enabled: sampled.length > 0,
      refetchInterval: WEATHER_REFRESH_INTERVAL_MS,
    },
    getQueryClient(),
  );
  const { data } = query;
  const error = useHeldFailure(query);
  const items = useMemo(() => {
    if (route === null || !data || error) return [];
    return routeWarningTimelineItems(
      data,
      sampled.map(({ km }) => km),
      route.clock,
      route.fromKm,
    );
  }, [route, data, error, sampled]);
  return { data, items, error: route === null ? null : error };
}

/** 天気・観測・警報等を取る。ふだんは`location`（出発地）で取り、走行中は今の位置`following`で取る。選んだルート`route`が
 * あれば、それを通る時刻に当たる注意報級の時間帯も警告に加える。 */
export function useWeatherConditions(
  location: Coordinates,
  originLocated: boolean,
  following: Coordinates | null,
  route: WarningRoute | null,
): UseWeatherConditionsResult {
  const t = useTranslations();
  const amedas = useLocationFetch("amedas", getAmedasObservation, location, originLocated, following, validArea);
  const gridPointHours = useLocationFetch("gridPointHours", getGridPointHours, location, originLocated, following);
  const areaForecast = useLocationFetch(
    "areaForecast",
    getAreaForecast,
    location,
    originLocated,
    following,
    (data) => data.forecast?.valid_area,
  );

  // 警告は、取れない間その出所のバッジを出さず、失敗した出所を別に渡す（バッジが無いのを「警告なし」と読ませない）。
  // 空の応答は「出ていない」だけを表し、backendが配信元から取れなかったときも失敗（502）で届く。
  const warnings = useLocationFetch("warnings", getWeatherWarnings, location, originLocated, following, validArea);
  const wbgt = useLocationFetch("wbgt", getWbgtStatus, location, originLocated, following, validArea);
  const flood = useLocationFetch("flood", getFloodForecasts, location, originLocated, following, validArea);

  const weatherWarnings = warnings.error ? null : warnings.data;
  const wbgtStatus = wbgt.error ? null : wbgt.data;
  const floodForecasts = flood.error ? null : flood.data;
  const routeTimeline = useRouteWarningTimeline(route);
  // 走りの記録に、そのとき見せた予報を受けたまま残す（中身が変わったときだけ。取り直して同じなら同じ値が返る）。
  useEffect(() => {
    if (gridPointHours.data) noteRideTrackForecast("gridPointHours", gridPointHours.data, Date.now());
  }, [gridPointHours.data]);
  // 予報が当たる範囲は見せていないので残さず、範囲だけが変わったとき（市町村の境を越えた）は残し直さない。
  const forecast = areaForecast.data?.forecast;
  const shownForecast = forecast ? JSON.stringify({ ...forecast, valid_area: null }) : null;
  useEffect(() => {
    if (shownForecast !== null) noteRideTrackForecast("areaForecast", JSON.parse(shownForecast), Date.now());
  }, [shownForecast]);
  useEffect(() => {
    if (routeTimeline.data) noteRideTrackForecast("routeWarningTimeline", routeTimeline.data, Date.now());
  }, [routeTimeline.data]);

  const warningBadgeItems = useMemo<WarningBadgeItem[]>(() => {
    const jmaItems: WarningBadgeItem[] = weatherWarnings
      ? weatherWarnings.warnings.map((warning) => ({
          id: warning.code,
          label: warning.name,
          level: warning.level,
          source: "jma",
          title: additionsNote(warning.additions),
        }))
      : [];
    // 暑さ指数は段が無い間（値の無い提供期間外・「ほぼ安全」等）は出さない。
    const wbgtReading = wbgtStatus?.reading;
    const wbgtItem: WarningBadgeItem[] = wbgtReading
      ? [
          {
            id: "wbgt",
            label: t("conditions.warning.wbgtLabel", {
              name: t("conditions.warning.source.wbgt"),
              level: wbgtReading.label,
            }),
            level: wbgtReading.level,
            source: "wbgt",
            title: t("conditions.warning.wbgtValue", {
              name: t("conditions.warning.source.wbgt"),
              value: wbgtReading.value.toFixed(1),
            }),
          },
        ]
      : [];
    const floodItems: WarningBadgeItem[] = (floodForecasts?.forecasts ?? []).map((forecast) => ({
      id: `flood-${forecast.river_code}`,
      label: forecast.label,
      level: forecast.badge_level,
      source: "flood",
      title: forecast.condition,
    }));
    return [...jmaItems, ...wbgtItem, ...floodItems, ...routeTimeline.items];
  }, [weatherWarnings, wbgtStatus, floodForecasts, routeTimeline.items, t]);

  const warningFetchFailures = useMemo<FetchFailure[]>(
    () =>
      (
        [
          { id: "jma", error: warnings.error },
          { id: "wbgt", error: wbgt.error },
          { id: "flood", error: flood.error },
          { id: "route-timeline", error: routeTimeline.error },
        ] as const
      ).flatMap(({ id, error }) =>
        error
          ? [
              {
                id,
                label: t(`conditions.warning.source.${id}`),
                detail: error,
                effect: t("conditions.warning.badgeHidden"),
              },
            ]
          : [],
      ),
    [warnings.error, wbgt.error, flood.error, routeTimeline.error, t],
  );

  return {
    amedas: amedas.data,
    amedasError: amedas.error,
    gridPointHours: gridPointHours.data,
    gridPointHoursError: gridPointHours.error,
    areaForecast: forecast ?? null,
    areaForecastError: areaForecast.error,
    warningBadgeItems,
    warningFetchFailures,
  };
}
