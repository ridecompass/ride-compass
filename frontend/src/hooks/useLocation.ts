"use client";

import { translate } from "@/i18n/config";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { samePosition } from "@/lib/geoDistance";
import { PERMISSION_DENIED } from "@/lib/geolocationError";
import type { FetchFailure } from "@/types/fetchFailure";
import type { Coordinates, LocationSource } from "@/types/route";

// 位置が取れないときの初期地点（東京都北区・王子駅付近）。ここからはルートを生成せず、天候・警報も取らない。
const DEFAULT_LOCATION: Coordinates = { latitude: 35.7597, longitude: 139.7387 };
const GEOLOCATION_TIMEOUT_MS = 8000;

interface Origin {
  point: Coordinates;
  source: LocationSource;
}

interface UseLocationResult {
  /** 出発地。 */
  location: Coordinates;
  locationSource: LocationSource;
  /** 位置が分かっているか（取れたか、手で置いたか）。分からない間の`location`は初期地点で、利用者のいる場所と関係が無い。 */
  originLocated: boolean;
  /** 現在地（走行モードの間は走行モードが受けた位置、ほかは最後に取れた位置）。まだ取れていなければnull。 */
  here: Coordinates | null;
  /** 出発地が、最後に取れた現在地にあるか（偽なら「出発地を現在地に戻す」で動く）。 */
  originAtHere: boolean;
  /** 位置が分からないことの常設ヘッダーの印の項目。最初の取得（自動取得か、それを追い越した取り直し）が決着するまでは
   * 出さない（許可ダイアログへの応答はどんな長さの待ちも超えうるので、時間で待たない）。 */
  locationFailure: FetchFailure | null;
  locating: boolean;
  /** 「現在地に移動」が取れなかった文。時間では消えず、`dismissLocateError`か、現在地が取れたときに消える。 */
  locateError: string | null;
  /** 取れなかった文を閉じる（知らせの×）。 */
  dismissLocateError: () => void;
  /** 「現在地に移動」: 現在地を取り直し、取れたら`onLocated`へ渡す。分かっている出発地は動かさない。 */
  locateMe: (onLocated?: (point: Coordinates) => void) => void;
  /** 「出発地を現在地に戻す」: 現在地を取り直し、出発地もそこへ置く。走行モードの間は取り直さず、走行モードが受けた位置へ置く。 */
  resetOriginToCurrent: () => void;
  /** 出発地を手で決める（地図のタップ・ピンのドラッグ・探して選んだ地点）。まだ返っていない取得が後から上書きしないようにする。 */
  setManualLocation: (point: Coordinates) => void;
  /** 走り終えたときの位置を、最後に取れた位置として覚える（走る前の位置へ戻さない）。 */
  rememberHere: (point: Coordinates) => void;
}

/** 位置の取得と保持。出発地と現在地を分けて持ち、取れた現在地は出発地がまだ分からないとき（と、出発地を現在地に戻すとき）
 * だけ出発地にする。マウント時の自動取得と取り直しは並走しうるので、最後に出した要求の結果だけを反映する。
 * `ridingAt`は走行モードが受けた現在地（走行モードの間だけ。ほかはnull）で、走っている間はこれを現在地にする。
 * `autoLocate`が偽の間は、マウント時の自動取得をしない（真になったときに1回取りに行く）。
 * `onOriginLocated`は、取った位置（走行中は走行モードが受けた位置）へ出発地を置いたときに呼ぶ（手で置いたときは呼ばない）。 */
export function useLocation(
  ridingAt: Coordinates | null,
  autoLocate: boolean,
  onOriginLocated?: (point: Coordinates) => void,
): UseLocationResult {
  const [origin, setOrigin] = useState<Origin>({ point: DEFAULT_LOCATION, source: "default" });
  // 取れた位置で出発地を置くかは今の出発地で決めるので、いまの値を参照でも持つ（取得の結果は後から届く）。
  const originNow = useRef(origin);
  const latestOnOriginLocated = useRef(onOriginLocated);
  useEffect(() => {
    latestOnOriginLocated.current = onOriginLocated;
  });
  const placeOrigin = useCallback((next: Origin) => {
    originNow.current = next;
    setOrigin(next);
    if (next.source === "geolocation") latestOnOriginLocated.current?.(next.point);
  }, []);
  const [here, setHere] = useState<Coordinates | null>(null);
  const [locationReady, setLocationReady] = useState(false);
  const [locating, setLocating] = useState(false);
  const [locateError, setLocateError] = useState<string | null>(null);

  const latestRequestId = useRef(0);
  // 出発地も置き直す要求の番号。手で出発地を決めると外す（その後に返っても、決めた出発地を上書きしない）。
  const originRequestId = useRef<number | null>(null);

  // 決着（locationReady）は、自動取得か取り直しかによらず、最後の要求で立てる。
  // 失敗したら`point`をnullにし、断られたかを`refused`に渡す。
  const requestPosition = useCallback(
    (moveOrigin: boolean, onSettled: (point: Coordinates | null, refused?: boolean) => void) => {
      const requestId = ++latestRequestId.current;
      if (moveOrigin) originRequestId.current = requestId;
      navigator.geolocation.getCurrentPosition(
        (position) => {
          if (requestId !== latestRequestId.current) return;
          const point = { latitude: position.coords.latitude, longitude: position.coords.longitude };
          const movesOrigin = originRequestId.current === requestId;
          setHere(point);
          setLocateError(null);
          if (movesOrigin || originNow.current.source === "default") placeOrigin({ point, source: "geolocation" });
          setLocationReady(true);
          onSettled(point);
        },
        (failure) => {
          if (requestId !== latestRequestId.current) return;
          setLocationReady(true);
          onSettled(null, failure.code === PERMISSION_DENIED);
        },
        { timeout: GEOLOCATION_TIMEOUT_MS },
      );
    },
    [placeOrigin],
  );

  // 自動取得の失敗は文を出さず、初期地点のまま`originLocated`が偽で残る（読み手はそれで仮の地点と分かる）。
  useEffect(() => {
    if (!autoLocate) return;
    if (!navigator.geolocation) {
      // effectの中で同期にsetStateしない（react-hooks/set-state-in-effect）。
      Promise.resolve().then(() => setLocationReady(true));
      return;
    }
    requestPosition(false, () => {});
  }, [requestPosition, autoLocate]);

  // 利用者が押した取り直しには、失敗を知らせる。
  const locate = useCallback(
    (moveOrigin: boolean, onLocated?: (point: Coordinates) => void) => {
      if (!navigator.geolocation) {
        setLocateError(translate("common.location.unsupported"));
        return;
      }
      setLocating(true);
      setLocateError(null);
      requestPosition(moveOrigin, (point, refused) => {
        if (point === null) setLocateError(translate(refused ? "common.location.denied" : "common.location.failed"));
        else onLocated?.(point);
        setLocating(false);
      });
    },
    [requestPosition],
  );
  const dismissLocateError = useCallback(() => setLocateError(null), []);
  const locateMe = useCallback((onLocated?: (point: Coordinates) => void) => locate(false, onLocated), [locate]);
  const resetOriginToCurrent = useCallback(() => {
    if (ridingAt === null) {
      locate(true);
      return;
    }
    originRequestId.current = null;
    placeOrigin({ point: ridingAt, source: "geolocation" });
  }, [locate, ridingAt, placeOrigin]);

  const setManualLocation = useCallback(
    (point: Coordinates) => {
      originRequestId.current = null;
      placeOrigin({ point, source: "manual" });
    },
    [placeOrigin],
  );

  // 走行モードが受けた位置も、取れた位置に数える（取れなかった文は、走っている間は出さず、走り終えた位置を覚えると消す）。
  const rememberHere = useCallback((point: Coordinates) => {
    setHere(point);
    setLocateError(null);
  }, []);
  const originLocated = origin.source !== "default";
  const currentHere = ridingAt ?? here;
  const originAtHere =
    origin.source === "geolocation" && currentHere !== null && samePosition(currentHere, origin.point);
  const locationFailure = useMemo<FetchFailure | null>(
    () =>
      locationReady && !originLocated
        ? {
            id: "location",
            label: translate("common.here"),
            effect: translate("common.location.effect"),
            onRetry: () => locateMe(),
          }
        : null,
    [locationReady, originLocated, locateMe],
  );

  return {
    location: origin.point,
    locationSource: origin.source,
    originLocated,
    here: currentHere,
    originAtHere,
    locationFailure,
    locating,
    locateError: ridingAt === null ? locateError : null,
    dismissLocateError,
    locateMe,
    resetOriginToCurrent,
    setManualLocation,
    rememberHere,
  };
}
