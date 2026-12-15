// 「ルート設定」の条件（`features/route/RouteForm/RouteForm.tsx`）を描いて操る足場。生成の条件とほかの props の既定を置き、
// プリセットの選び手が読む費用の軸の一覧に既定の応答を与え（画面の設定の応答は、見たい値に合わせてテストが与える）、
// 選んでいる地点と地点の検索の欄の中身を持つ親の代わりで包んで描き、上げた操作を受け取る関数と、地図の真ん中を変えて描き直す関数を返す。
// 保存した地点を渡さなければ本物の置き場（この端末の保存）を通すので、保存した地点・検索の履歴を見るテストは`beforeEach`で
// `window.localStorage.clear()`を呼ぶ。
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ComponentProps, type ReactNode } from "react";
import { onTestFinished, vi } from "vitest";

import { usePlaceLookup } from "@/features/route/PlaceSearch/usePlaceLookup";
import { useSavedPlaces } from "@/features/route/useSavedPlaces";
import RouteForm from "@/features/route/RouteForm/RouteForm";
import { translate } from "@/i18n/config";
import type { Coordinates, PointTarget } from "@/types/route";
import { DepartureChip, SpeedChip } from "@/features/conditions/RideConditionBar/RideConditionChips";
import { rideConditionsOf } from "@/testing/rideConditions";
import { STANDARD_PROFILE_SETTINGS } from "@/features/route/routeProfiles";
import { serveCostAxisCatalog } from "@/testing/backendServer";

/** 旅程の札が見る走行条件（札の中は見ない）。 */
const RIDE = rideConditionsOf({ departureTime: new Date("2026-06-01T08:00:00+09:00") });

type Props = ComponentProps<typeof RouteForm>;
/** 部品へ渡す値。生成の条件の欄（`conditions`）とほかの props を並べて渡し、`renderForm` が分ける。 */
type Options = Partial<Props["conditions"]> &
  Partial<Omit<Props, "conditions">> & {
    /** スマホの板の条件の顔として描くか（「ルート生成」は板の見出しが持つので描かない）。 */
    isMobile?: boolean;
  };

/** 出発地の位置（現在地）。 */
export const ORIGIN = { latitude: 35.75, longitude: 139.73 };

/** 置いた目的地。 */
export const DESTINATION = { latitude: 35.1, longitude: 139.1 };

/** 作っていない・作れる・条件を変えていない生成の状態。 */
export const IDLE_GENERATION = {
  blocked: null,
  conditionsDirty: false,
  running: false,
  progressLabel: undefined,
  progressShortLabel: undefined,
  submit: () => Promise.resolve(),
  cancel: () => {},
} satisfies Props["generation"];

/** コールバック以外の既定。見たい値はテストが渡す。 */
const BASE = {
  loop: false,
  distanceInput: "30",
  distanceTargeted: true,
  maxRoutesInput: "8",
  costPreference: STANDARD_PROFILE_SETTINGS.cost_preference,
  roadAvoidance: STANDARD_PROFILE_SETTINGS.road_avoidance,
  waypoints: [],
  bands: [],
  destination: null,
  origin: ORIGIN,
  originManual: false,
  originLocated: true,
  originAtHere: true,
  selectedPoint: { role: "origin" },
  here: ORIGIN,
  placing: true,
  foundAt: () => null,
  originFound: null,
  closedItinerary: null,
  generation: IDLE_GENERATION,
} satisfies Options;

/** 置いた経由地（地点は並べるだけ）。 */
export function waypointsOf(count: number) {
  return Array.from({ length: count }, (_, i) => ({ latitude: 35 + i * 0.01, longitude: 139 }));
}

/** 選んでいる地点・地点の検索の欄の中身・保存した地点を持つ親の代わり（選ぶと上げ、その地点を選んだことにして描き直す）。 */
function Selecting({
  initial,
  onSelect,
  mapCenter,
  children,
}: {
  initial: PointTarget;
  onSelect: (target: PointTarget) => void;
  mapCenter: Coordinates;
  children: (
    selected: PointTarget,
    select: (target: PointTarget) => void,
    lookup: ReturnType<typeof usePlaceLookup>,
    savedPlaces: Props["savedPlaces"],
  ) => ReactNode;
}) {
  const [selected, setSelected] = useState(initial);
  const lookup = usePlaceLookup(mapCenter);
  const savedPlaces = useSavedPlaces();
  return children(
    selected,
    (target) => {
      setSelected(target);
      onSelect(target);
    },
    lookup,
    savedPlaces,
  );
}

export function renderForm({ isMobile = false, ...options }: Options = {}, mapCenter: Coordinates = ORIGIN) {
  serveCostAxisCatalog();
  const handlers = {
    setDistanceInput: vi.fn(),
    setDistanceTargeted: vi.fn(),
    setMaxRoutesInput: vi.fn(),
    setCostPreference: vi.fn(),
    setRoadAvoidance: vi.fn(),
    switchShape: vi.fn(),
    removeWaypoint: vi.fn(),
    setDrawing: vi.fn(),
    removeBand: vi.fn(),
    reverseBand: vi.fn(),
    reorderPoints: vi.fn(),
    clearDestination: vi.fn(),
    onOriginReset: vi.fn(),
    selectPoint: vi.fn(),
    onPlace: vi.fn(),
    onOpenDetails: vi.fn(),
    ride: {
      departure: (disclosure: boolean) => <DepartureChip ride={RIDE} disclosure={disclosure} />,
      speed: (disclosure: boolean) => <SpeedChip ride={RIDE} disclosure={disclosure} />,
    },
  };
  if (isMobile) {
    document.documentElement.style.setProperty("--is-mobile", "1");
    onTestFinished(() => {
      document.documentElement.style.removeProperty("--is-mobile");
    });
  }
  const element = (center: Coordinates) => {
    const {
      origin,
      originManual,
      originLocated,
      originAtHere,
      onOriginReset,
      originFound,
      onPlace,
      onOpenDetails,
      ride,
      closedItinerary,
      generation,
      savedPlaces,
      here,
      placing,
      selectedPoint,
      selectPoint,
      ...conditions
    } = {
      ...BASE,
      ...handlers,
      ...options,
    };
    return (
      <Selecting initial={selectedPoint} onSelect={selectPoint} mapCenter={center}>
        {(selected, select, lookup, storedPlaces) => (
          <RouteForm
            conditions={{ ...conditions, selectedPoint: selected, selectPoint: select }}
            generation={generation}
            onOpenDetails={onOpenDetails}
            ride={ride}
            closedItinerary={closedItinerary}
            origin={origin}
            originManual={originManual}
            originLocated={originLocated}
            originAtHere={originAtHere}
            originAsks={0}
            originRowRef={{ current: null }}
            onOriginReset={onOriginReset}
            originFound={originFound}
            here={here}
            lookup={lookup}
            onPlace={onPlace}
            savedPlaces={savedPlaces ?? storedPlaces}
            placing={placing}
          />
        )}
      </Selecting>
    );
  };
  const view = render(element(mapCenter));
  return {
    ...handlers,
    moveMap: (center: Coordinates) => view.rerender(element(center)),
  };
}

/** 消す・現在地に戻す等のボタン。 */
export function button(name: string) {
  return screen.getByRole("button", { name });
}

/** 地点の一覧（通る順）の行の、押すと検索の小窓を開く所の名前（「出発地 現在地」「目的地 未設定」等）。 */
export function pointRows() {
  return within(screen.getByRole("list", { name: translate("route.pointList.order") }))
    .getAllByRole("button")
    .filter((row) => row.hasAttribute("aria-pressed"))
    .map((row) => row.getAttribute("aria-label") ?? row.textContent);
}

/** 地点の行を押して、その地点を探す小窓を開いて返す。 */
export async function openPointSearch(row: string, title = row.split(" ")[0]) {
  await userEvent.click(screen.getByRole("button", { name: new RegExp(`^${row}( |$)`) }));
  return screen.getByRole("dialog", { name: translate("route.search.find", { title }) });
}
