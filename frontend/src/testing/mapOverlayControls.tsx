// 「地図に表示する情報」の一覧（`features/map/MapOverlayControls/MapOverlayControls.tsx`）を描いて開き、行を読む道具。
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ComponentProps } from "react";
import { vi } from "vitest";

import { translate } from "@/i18n/config";
import MapOverlayControls, {
  type MapOverlayTab,
  type RoadColoring,
} from "@/features/map/MapOverlayControls/MapOverlayControls";
import type { OverlayLayerChip } from "@/features/map/MapOverlayControls/OverlayLayerRow";
import {
  MAP_LAYER_CATEGORY_ORDER,
  MAP_OVERLAY_GROUP_ORDER,
  mapOverlayGroupFor,
  type MapLayerCategory,
  type MapLayerId,
  type MapOverlayGroup,
} from "@/features/map/layers/mapLayers";

const TestIcon = () => <svg />;
export const LIST_NAME = translate("map.overlay.listName");

/** 群ごとの、源泉の並びのカテゴリ。 */
export function categoriesOf(group: MapOverlayGroup): MapLayerCategory[] {
  return MAP_LAYER_CATEGORY_ORDER.filter((category) => mapOverlayGroupFor({ category }) === group);
}
export const [ROAD] = MAP_OVERLAY_GROUP_ORDER;

/** 1件のレイヤー。既定では道路の群の1件目のカテゴリに属する。 */
export function chip(id: string, overrides: Partial<OverlayLayerChip> = {}): OverlayLayerChip {
  return { id: id as MapLayerId, icon: TestIcon, label: id, on: false, category: categoriesOf(ROAD)[0], ...overrides };
}

type Overrides = {
  anyLegendHidden?: boolean;
  range?: { routeOnly: boolean; selectable: boolean };
  /** 道路の色の分け方と、切り替えが効く層。 */
  roadColoring?: { value: RoadColoring; layerIds: string[] };
};

export function propsOf(
  layers: OverlayLayerChip[],
  {
    range = { routeOnly: false, selectable: true },
    roadColoring = { value: "class", layerIds: [] },
    ...overrides
  }: Overrides = {},
) {
  return {
    layers,
    range: { ...range, onChange: vi.fn() },
    mapTheme: { value: "light" as const, onChange: vi.fn() },
    onToggle: vi.fn(),
    onLegendEntryToggle: vi.fn(),
    onLegendAxisSetHidden: vi.fn(),
    onZoomToLayer: vi.fn(),
    onHideAllLayers: vi.fn(),
    anyLegendHidden: false,
    onShowAllLegendRows: vi.fn(),
    open: false,
    onOpenChange: vi.fn(),
    tab: "layers" as const,
    onTabChange: vi.fn(),
    roadColoring: {
      ...roadColoring,
      onChange: vi.fn(),
      onOpenRoadSettings: vi.fn(),
      levels: [],
      allLevels: true,
      onLevelCheck: vi.fn(),
    },
    ...overrides,
  };
}

/** 一覧の開け閉めとタブを持つ描き方（呼ぶ側の地図の見え方の代わり）。 */
function ControlledOverlay(props: ComponentProps<typeof MapOverlayControls>) {
  const [open, setOpen] = useState(props.open);
  const [tab, setTab] = useState<MapOverlayTab>(props.tab);
  return <MapOverlayControls {...props} open={open} onOpenChange={setOpen} tab={tab} onTabChange={setTab} />;
}

/** 描いて「地図に表示する情報」のボタンを押し、一覧を開く。 */
export async function setup(layers: OverlayLayerChip[], overrides: Overrides = {}) {
  const props = propsOf(layers, overrides);
  const user = userEvent.setup();
  const view = render(<ControlledOverlay {...props} />);
  await user.click(screen.getByRole("button", { name: LIST_NAME }));
  return { user, props, list: screen.getByRole("dialog", { name: LIST_NAME }), ...view };
}

/** 群に並んでいるレイヤーの行の名前（行のチェックボックスの名前）。 */
export const rowNames = (list: HTMLElement) =>
  within(list)
    .queryAllByRole("checkbox")
    .map((box) => box.getAttribute("aria-label"));
