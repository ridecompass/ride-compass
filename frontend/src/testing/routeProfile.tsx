// 道のりのグラフ（`features/route/RouteProfile/RouteProfile.tsx`）を描く足場。画面の設定（路面の種類・トンネルの道の層）の
// 応答を置き、東へ1kmずつ進む区間と、既定の受け口を渡した図を組む。`RouteProfile.test.tsx`と、「重ねる情報」の図を見る
// `RouteProfile.layers.test.tsx`が使う。
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { vi } from "vitest";

import RouteProfile from "@/features/route/RouteProfile/RouteProfile";
import { translate } from "@/i18n/config";
import { serveClientConfig } from "@/testing/backendServer";
import { clientConfigResponse, roadClass, roadClassCatalog, roadMapLayer } from "@/testing/clientConfig";
import { makeRouteSegment, penaltyFields } from "@/testing/routeFixtures";
import type { RouteSegmentDetail } from "@/types/route";

const SURFACE_ROAD_CLASSES = [
  roadClass("paved", { label: "舗装", color: "#111111" }),
  roadClass("gravel", { label: "砂利・未舗装", color: "#222222" }),
];
/** 道の区分の層（画面の設定の応答の`road_classes.map_layers`）。区間の小窓のテストは、ここから選んでいる層を組む。 */
const ROAD_LAYERS = [
  roadMapLayer("surface", { label: "路面の種類", has_no_data: true, classes: SURFACE_ROAD_CLASSES }),
  roadMapLayer("tunnel", { label: "トンネル", classes: [roadClass("tunnel", { label: "トンネル" })] }),
];
export const surfaceColor = (key: string) => SURFACE_ROAD_CLASSES.find((roadClass) => roadClass.key === key)!.color;

/** 画面の設定の応答を置く（テストのファイルの`beforeEach`で呼ぶ）。 */
export function serveProfileCatalog() {
  serveClientConfig(clientConfigResponse({ road_classes: roadClassCatalog({ map_layers: ROAD_LAYERS }) }));
}

/** 道のりのグラフが負荷を積む費用の軸。 */
export const PROFILE_COST_CATALOG = {
  axes: [
    { axisId: "ascent", label: "登坂", iconId: "" },
    { axisId: "vibration", label: "振動", iconId: "" },
  ],
  axisColors: { ascent: "rgb(18, 52, 86)", vibration: "rgb(86, 52, 18)" },
  loaded: true,
  failed: false,
};

/** ルート全体の代償の内訳（積む負荷の一覧の行）。 */
const PROFILE_PENALTY = {
  axis_seconds: { ascent: 40, vibration: 0 },
  preferred_seconds: 0,
  avoided_seconds: 0,
  turn_penalty_seconds: 0,
  total_seconds: 40,
};

// 北緯35度の上を東へ1kmずつ進む2区間。前は登坂だけが効き、標高を持つ。後ろは負荷の内訳も標高も無い。
export const CLIMB = makeRouteSegment({
  distance_km: 1,
  ...penaltyFields({ ascent: 40 }, 1),
  geometry: {
    type: "LineString",
    coordinates: [
      [139, 35, 12],
      [139.01, 35, 31.6],
    ],
  },
  point_distances_m: [0, 1000],
  start_latitude: 35,
  start_longitude: 139,
  end_latitude: 35,
  end_longitude: 139.01,
});
export const UNKNOWN = makeRouteSegment({
  distance_km: 1,
  start_latitude: 35,
  start_longitude: 139.01,
  end_latitude: 35,
  end_longitude: 139.02,
});
// 区間の中身を見る区間。舗装の道でトンネルではない（「該当なし」）。
export const PAVED: RouteSegmentDetail = {
  ...CLIMB,
  estimated_arrival_time: "2026-10-04T00:42:00Z",
  road_classes: { surface: [{ distance_km: 1, value: "paved" }], tunnel: [{ distance_km: 1, value: null }] },
};

type Props = ComponentProps<typeof RouteProfile>;

/** `CLIMB`・`UNKNOWN`を2kmの横軸で描き、標高を重ねた図（`props`で上書きする）。 */
export function profileElement(props: Partial<Props> = {}) {
  return (
    <RouteProfile
      segments={[CLIMB, UNKNOWN]}
      catalog={PROFILE_COST_CATALOG}
      penalty={PROFILE_PENALTY}
      facts={{}}
      scaleKm={2}
      selected={null}
      layers={{ ids: ["elevation"], toggle: vi.fn() }}
      waypointKms={[]}
      arrivalClock={null}
      {...props}
    />
  );
}

/** `profileElement`を描き、重ねる情報を切り替える知らせの受け口と、描き直す関数を返す。 */
export function renderProfile(props: Partial<Props> = {}) {
  const toggle = vi.fn();
  const { rerender } = render(profileElement({ layers: { ids: ["elevation"], toggle }, ...props }));
  return { toggle, rerender };
}

export async function openLayers() {
  await userEvent.click(screen.getByRole("tab", { name: translate("route.profile.layerPicker") }));
}
