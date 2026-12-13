"use client";

/** 地図を塗るレンズの選びと、そこから導く、塗っているレンズのタイル・道の値を取る走る条件・レンズの操作部品への値。 */
import { useTranslations } from "next-intl";
import { useMemo, type ComponentProps } from "react";

import type LensControl from "@/features/map/LensControl/LensControl";
import { lensMapLayerId, type LayerDataStatusByLayer } from "@/features/map/layers/mapLayers";
import { UNSELECTED_LENS_ID, type LensId } from "@/lib/mapDisplay/routeStyleModes";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { costLensOptions } from "@/features/map/costLens";
import { useLensTileUrl } from "@/features/map/lensTiles";
import { windPreviousRunNotice } from "@/lib/previousRun";
import { useStoredState } from "@/hooks/useStoredState";
import type { RideConditions } from "@/features/map/regionApi";
import type { useTimeFrames } from "@/features/map/useTimeFrames";
import type { WayValueCondition } from "@/lib/mapDisplay/mapLens";
import { countsAxis, DISABLED_LABEL } from "@/lib/costPreference";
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
}

interface LensControlState {
  /** 選んでいるレンズ（選べるレンズに無いものを選んでいたら、選んでいない状態）。 */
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

/** レンズ`lensId`が数える負荷を塗るか。総合は数える軸が1つでもあるとき（`totalCounted`）、軸はその軸を数えるとき。 */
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
}: LensControlInputs): LensControlState {
  const t = useTranslations();
  const costCatalog = useCostAxisCatalog();
  const lenses = mapCatalog.lenses;
  const totalLens = costCatalog.lenses?.totalLens ?? null;
  // 数える軸が1つも無い間は総合も数えないので、総合を選べず、総合の名前と凡例を出さず、ルートの線も負荷で塗らず、選べる負荷が
  // 無いことを添える。
  const totalCounted = useMemo(
    () => costCatalog.axes.some((axis) => countsAxis(costPreference, axis.axisId)),
    [costCatalog.axes, costPreference],
  );
  const [storedLens, setLens] = useStoredState<LensId>(
    "ridecompass:route-style-mode",
    t("map.stored.lens"),
    UNSELECTED_LENS_ID,
  );
  // 選べるレンズは、総合と、数える軸（無効の軸は地図のどこにも出さない）。
  const selectable = lenses.filter((candidate) =>
    lensCounted(candidate.lensId, costPreference, totalLens?.axisId, totalCounted),
  );
  // 選んでいたレンズが選べるレンズに無ければ（軸をあとから数えなくした・今の費用の軸の一覧に無い・一覧が届く前）、選んでいない
  // 状態として扱う（選びは残し、また選べるようになれば塗る）。
  const lens = selectable.some((candidate) => candidate.lensId === storedLens) ? storedLens : UNSELECTED_LENS_ID;
  const painted = surroundingsShown && lens !== UNSELECTED_LENS_ID ? lens : null;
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
      axisOptions: costLensOptions(selectable),
      totalLabel: totalCounted ? (totalLens?.label ?? null) : null,
      legend: totalCounted ? lensLegend(lens, hasDetail, mapCatalog) : [],
      hasDetail,
      caveat: windPreviousRunNotice(
        paintedLens?.materialConditions.includes("at") ? frames.lensWindPreviousRunFrom : null,
      ),
      catalogNotice: !costCatalog.loaded
        ? costCatalog.failed
          ? t("map.lens.catalogFailed")
          : t("map.lens.catalogLoading")
        : totalCounted
          ? null
          : t("map.lens.noCountedAxis", {
              tab: t("route.settingsTabs.weights"),
              total: totalLens?.label ?? "",
              disabled: DISABLED_LABEL,
            }),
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
