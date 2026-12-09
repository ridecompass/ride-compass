"use client";

/** 地図を塗るレンズの選びと、そこから導く、塗っているレンズのタイル・道の値を取る走る条件・レンズの操作部品への値。 */
import { useMemo, type ComponentProps } from "react";

import type LensControl from "@/features/map/LensControl/LensControl";
import {
  lensMapLayerId,
  THIN_ROADS_OMITTED_NOTICE,
  type LayerDataStatusByLayer,
} from "@/features/map/layers/mapLayers";
import { UNSELECTED_LENS_ID, type LensId } from "@/lib/mapDisplay/routeStyleModes";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { costLensOptions } from "@/features/map/costLens";
import { useLensTileUrl } from "@/features/map/lensTiles";
import { windPreviousRunNotice } from "@/lib/previousRun";
import { useStoredState } from "@/hooks/useStoredState";
import type { RideConditions } from "@/features/map/regionApi";
import type { useTimeFrames } from "@/features/map/useTimeFrames";
import type { WayValueCondition } from "@/lib/mapDisplay/mapLens";
import { axisSettingOf, countsAxis, DISABLED_LABEL } from "@/lib/costPreference";
import type { MapCatalog } from "@/features/map/mapCatalog";
import type { CostPreference } from "@/types/route";

import { lensLegend } from "./lens";

interface LensControlInputs {
  /** 選択中の候補の区間まで確定しているか（ルート確定後）。 */
  hasDetail: boolean;
  /** 費用のレンズを塗る利用者の値（`useMapView`の入力）。 */
  costPreference: CostPreference;
  /** 道に付く層を地図全体に出しているか。出していない間は、どのレンズでも周りの道を塗らない。 */
  surroundingsShown: boolean;
  mapCatalog: MapCatalog;
  frames: ReturnType<typeof useTimeFrames>;
  /** 段に丸めた走る向き（走っていなければnull）と、塗りに使う速さ。 */
  bearingDeg: number | null;
  speedKmh: number;
  /** 地図から上がる、レイヤーごとの取得の状態。 */
  mapLayerStatus: LayerDataStatusByLayer;
  /** レンズのタイルが、今のズームで細い道を省いているか。 */
  thinRoadsOmitted: boolean;
}

interface LensControlState {
  /** 選んでいるレンズ（数えない軸を選んでいたら、選んでいない状態）。 */
  lens: LensId;
  /** 数える軸が1つでもあるか。無い間は総合も数えない。 */
  totalCounted: boolean;
  /** 塗っているレンズのタイルのURL（`useLensTileUrl`）。 */
  lensTileUrl: string | null | undefined;
  /** 地図の道の値を取る走る条件。 */
  wayConditions: RideConditions;
  /** 周りの道を塗っているレンズが使う走る条件。 */
  lensConditions: readonly WayValueCondition[];
  control: ComponentProps<typeof LensControl>;
}

/** レンズ`lensId`が数える難所を塗るか。総合は数える軸が1つでもあるとき（`totalCounted`）、軸はその軸を数えるとき。 */
function lensCounted(
  lensId: string,
  preference: CostPreference,
  totalLensId: string | undefined,
  totalCounted: boolean,
): boolean {
  return lensId === totalLensId ? totalCounted : countsAxis(preference, lensId);
}

export function useLensControl({
  hasDetail,
  costPreference,
  surroundingsShown,
  mapCatalog,
  frames,
  bearingDeg,
  speedKmh,
  mapLayerStatus,
  thinRoadsOmitted,
}: LensControlInputs): LensControlState {
  const costCatalog = useCostAxisCatalog();
  const lenses = mapCatalog.lenses;
  const totalLens = costCatalog.lenses?.totalLens ?? null;
  // 数える軸が1つも無い間は総合も数えないので、総合を選べず、総合の名前と凡例を出さず、ルートの線も難所で塗らず、選べる難所が
  // 無いことを添える。
  const totalCounted = useMemo(
    () => costCatalog.axes.some((axis) => countsAxis(costPreference, axis.axisId)),
    [costCatalog.axes, costPreference],
  );
  const [storedLens, setLens] = useStoredState<LensId>(
    "ridecompass:route-style-mode",
    "色分けする要因",
    UNSELECTED_LENS_ID,
  );
  // 選んでいたレンズの軸をあとから数えなくしたら、選んでいない状態として扱う（選びは残し、数え直せばまた塗る）。
  const lens = lensCounted(storedLens, costPreference, totalLens?.axisId, totalCounted)
    ? storedLens
    : UNSELECTED_LENS_ID;
  const painted = surroundingsShown ? lens : null;
  // タイルは、全道路を塗っているレンズの分だけ取る（塗っていないレンズの値は地図に出ない）。
  const paintedLens = lenses.find((candidate) => candidate.lensId === painted);
  const wayConditions = useMemo(
    () => ({
      bearingDeg,
      lensFrame: frames.lens,
      roadSurfaceFrame: frames.roadSurface,
      speedKmh,
      paintedLensId: painted,
    }),
    [bearingDeg, frames.lens, frames.roadSurface, speedKmh, painted],
  );
  const lensTileUrl = useLensTileUrl(paintedLens, wayConditions, costPreference, totalLens?.axisId ?? null);
  const factsPreference = costCatalog.lenses?.factsPreference;

  return {
    lens,
    totalCounted,
    lensTileUrl,
    wayConditions,
    // 走る向きで塗りが変わるのは、走る向きを渡している走行中だけ。
    lensConditions: (paintedLens?.conditions ?? []).filter(
      (condition) => condition !== "bearing_deg" || bearingDeg !== null,
    ),
    control: {
      lens,
      onLensChange: setLens,
      // 選べるレンズは、総合と、数える軸（無効の軸は地図のどこにも出さない）。
      axisOptions: costLensOptions(
        lenses.filter((candidate) => lensCounted(candidate.lensId, costPreference, totalLens?.axisId, totalCounted)),
      ),
      totalLabel: totalCounted ? (totalLens?.label ?? null) : null,
      legend: totalCounted ? lensLegend(lens, hasDetail, mapCatalog) : [],
      hasDetail,
      caveat:
        [
          // 軸のレンズは、つまみかその軸の倍率が段の名前の事実を求めた値と違うと、同じ事実の道を別の段で塗る。
          painted !== null &&
          painted !== totalLens?.axisId &&
          factsPreference !== undefined &&
          (costPreference.strength !== factsPreference.strength ||
            axisSettingOf(costPreference, painted) !== factsPreference.multipliers[painted])
            ? "難所の重みを変えているため、地図の色と凡例の数値は一致しません。"
            : null,
          windPreviousRunNotice(paintedLens?.materialConditions.includes("at") ? frames.lensWindPreviousRunFrom : null),
          paintedLens && thinRoadsOmitted ? THIN_ROADS_OMITTED_NOTICE : null,
        ]
          .filter((line) => line !== null)
          .join(" ") || null,
      catalogNotice: !costCatalog.loaded
        ? costCatalog.failed
          ? "要因の一覧を取得できないため、色分けする要因を選べません。"
          : "要因の一覧を読み込んでいます。"
        : totalCounted
          ? null
          : `「難所」タブの総合か全部の要因が${DISABLED_LABEL}のため、色分けできる難所はありません。`,
      // タイルを取れない（出発時刻の風のコマが無い）間は失敗、コマの一覧を待つ間は読み込み中、それ以外は地図のソースの状態。
      dataStatus: paintedLens
        ? lensTileUrl === null
          ? "error"
          : lensTileUrl === undefined
            ? "loading"
            : mapLayerStatus[lensMapLayerId(paintedLens.lensId)]
        : undefined,
    },
  };
}
