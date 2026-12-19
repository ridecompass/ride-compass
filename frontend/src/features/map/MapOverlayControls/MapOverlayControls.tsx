"use client";

import { useTranslations } from "next-intl";
import { useState, type ReactElement } from "react";
import {
  MAP_LAYER_CATEGORY_ORDER,
  MAP_OVERLAY_GROUP_ORDER,
  mapOverlayGroupFor,
  type MapLayerId,
  type MapOverlayGroup,
} from "@/features/map/layers/mapLayers";
import { List } from "@/components/ui/List/List";
import type { LevelCheck, LevelCheckState } from "@/features/map/view/avoidanceLevelChecks";
import type { AvoidanceLevel } from "@/lib/roadAvoidance";
import {
  ClearAllFiltersIcon,
  ClearAllLayersIcon,
  EnvironmentDataIcon,
  SpotDataIcon,
} from "@/components/ui/icons/icons";
import { RoadIcon } from "@/components/ui/icons/layerIcons";
import { LayersStackIcon } from "@/components/ui/icons/lucideIcons";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/Tabs/Tabs";
import { Badge } from "@/components/ui/Badge/Badge";
import { Button, MapCtrlLabel } from "@/components/ui/Button/Button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { cn } from "@/lib/cn";
import { textVariants } from "@/components/ui/Text/Text";
import { MAP_OVERLAY_GROUP_LABELS } from "@/lib/mapDisplay/overlayGroups";
import { cardVariants } from "@/components/ui/Card/Card";
import OverlayLayerRow, {
  FILTERED_LABEL,
  FilteredMark,
  isLegendFiltered,
  type LegendHandlers,
  type OverlayLayerChip,
} from "./OverlayLayerRow";
import AvoidanceLevelChecks from "./AvoidanceLevelChecks";
import ItemChooser from "./ItemChooser";
import MapLookSettings, { type MapLookSettingsProps } from "./MapLookSettings";
import { useOverlayGroupChoices } from "./useOverlayGroupChoices";
import { AddMark, DisclosureMark } from "@/components/ui/icons/marks";

interface MapOverlayControlsProps extends LegendHandlers, MapLookSettingsProps {
  layers: readonly OverlayLayerChip[];
  onToggle: (id: MapLayerId, on: boolean) => void;
  /** 一覧の行を全部OFFにする（既定へ戻すのではない）。 */
  onHideAllLayers: () => void;
  /** 地図に出しているもの（色分けと、出しているレイヤー）の凡例で隠している行があるか。色分けの凡例は一覧の外にあるため、呼ぶ側が数える。 */
  anyLegendHidden: boolean;
  /** 凡例で隠した行を全部戻す。 */
  onShowAllLegendRows: () => void;
  /** 一覧を開いているかと、開いているタブ（呼ぶ側が持つ。道路タブから項目のタブで開く）。 */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tab: MapOverlayTab;
  onTabChange: (tab: MapOverlayTab) => void;
  roadColoring: RoadColoringControl;
}

/** 一覧のタブ。 */
export type MapOverlayTab = "layers" | "look";

/** 道路の色の分け方。種類ごと（層の区分の色）か、避け方ごと（道路タブで選んだ避け方の色）。 */
export type RoadColoring = "class" | "avoidance";

interface RoadColoringControl {
  value: RoadColoring;
  onChange: (value: RoadColoring) => void;
  /** 切り替えが効く層（道路タブに避け方の行のある層）。この層を持つ群の見出しの下に切り替えを置く。 */
  layerIds: readonly string[];
  /** ルート設定の道路タブを開く。 */
  onOpenRoadTab: () => void;
  /** 避け方ごとの間の、段ごとのチェックと全部の段のチェック（出している層の凡例の行をまとめて切り替える）。 */
  levels: readonly LevelCheck[];
  allLevels: LevelCheckState | null;
  onLevelCheck: (level: AvoidanceLevel | null, on: boolean) => void;
}

const MAP_OVERLAY_GROUP_ICONS: Record<MapOverlayGroup, (props: { size?: number }) => ReactElement> = {
  road: RoadIcon,
  environment: EnvironmentDataIcon,
  spot: SpotDataIcon,
};

/** 地図の上に浮かせる一覧。画面の端・下端に収まる大きさはRadixが測り、▾は一覧の中の行の下に開く——一覧の上に
 * 別の浮きパネルを重ねると、スマホの幅では行そのものを覆い、下端で切れる。重なり順は`Popover`の既定（地図の下の板より上）の
 * まま——下端まで伸びた一覧がスマホの地図の下の板の下へ潜ると、潜った行を押せない。 */
const FLOATING_PANEL_CLASS = cn(
  cardVariants({ variant: "glass" }),
  "max-w-[min(calc(100vw-2*var(--space-3)),var(--radix-popover-content-available-width))] px-3 py-2",
);

// 地図に重ねる情報の出し入れの入口（「地図に表示する情報」のボタン）と、押すと開く一覧（重ねる情報と、見た目のタブ）。レイヤー固有の知識を持たない描画係で、
// レイヤーが増えてもここは変わらない（群の分け方と並びはレイヤーカタログから導く）。置き場は呼び出し側が決める。
export default function MapOverlayControls({
  layers,
  range,
  mapTheme,
  onToggle,
  onLegendEntryToggle,
  onLegendAxisSetHidden,
  onZoomToLayer,
  onHideAllLayers,
  anyLegendHidden,
  onShowAllLegendRows,
  open,
  onOpenChange,
  tab,
  onTabChange,
  roadColoring,
}: MapOverlayControlsProps) {
  const t = useTranslations("map.overlay");
  const tCommon = useTranslations("common");
  // 画面の名前（「情報」のボタンが開く一覧の見出し）。
  const listName = t("listName");
  const handlers = { onLegendEntryToggle, onLegendAxisSetHidden, onZoomToLayer };
  const shownCount = layers.filter((layer) => layer.on).length;
  const anyFiltered = layers.some(isLegendFiltered);
  const { isCollapsed, toggleCollapsed, isListed, toggleListed } = useOverlayGroupChoices(onToggle);
  const [choosingGroup, setChoosingGroup] = useState<MapOverlayGroup | null>(null);

  const groups = MAP_OVERLAY_GROUP_ORDER.flatMap((group) => {
    const members = MAP_LAYER_CATEGORY_ORDER.flatMap((category) =>
      layers.filter((layer) => layer.category === category && mapOverlayGroupFor(layer) === group),
    );
    if (members.length === 0) return [];
    const label = MAP_OVERLAY_GROUP_LABELS[group];
    const Icon = MAP_OVERLAY_GROUP_ICONS[group];
    const collapsed = isCollapsed(group);
    const choosing = choosingGroup === group;
    const listed = members.filter((member) => isListed(group, members, member));
    const unlistedCount = members.length - listed.length;
    const colorable = members.some((member) => roadColoring.layerIds.includes(member.id));
    const byAvoidance = roadColoring.value === "avoidance";
    return [
      <section key={group} aria-label={label} className="flex flex-col">
        <div className="flex items-center gap-1">
          <h3 className={cn(textVariants({ variant: "note" }), "m-0 min-w-0 flex-1 font-bold")}>
            <Button
              variant="ghost"
              size="bare"
              className="w-full justify-start gap-1.5 py-0.5 text-inherit hover:enabled:bg-transparent hover:enabled:text-inherit font-bold"
              aria-expanded={!collapsed}
              onClick={() => toggleCollapsed(group)}
              usage={t("groupToggleUsage")}
            >
              <Icon size={14} />
              {label}
              {/* たたんでいる間は行が見えないため、見出しが行の絞り込みを示す。 */}
              {collapsed && members.some(isLegendFiltered) && <FilteredMark />}
              <DisclosureMark className={cn("transition-transform duration-150", !collapsed && "rotate-180")} />
            </Button>
          </h3>
          {!choosing && (
            <Button variant="ghost" size="xs" onClick={() => setChoosingGroup(group)} usage={t("chooseItemsUsage")}>
              <AddMark />
              {unlistedCount > 0 ? t("chooseItemsWithHidden", { count: String(unlistedCount) }) : t("chooseItems")}
            </Button>
          )}
        </div>
        {choosing ? (
          <ItemChooser
            members={members}
            isListed={(member) => isListed(group, members, member)}
            onToggleListed={(member) => toggleListed(group, members, member)}
            onDone={() => setChoosingGroup(null)}
          />
        ) : (
          !collapsed && (
            <>
              {colorable && (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1">
                  <span className="text-caption font-bold text-muted">{t("roadColoring")}</span>
                  <ToggleGroup
                    variant="compact"
                    value={roadColoring.value}
                    onValueChange={(next) => roadColoring.onChange(next === "avoidance" ? "avoidance" : "class")}
                    aria-label={t("roadColoring")}
                    usage={t("roadColoringUsage")}
                  >
                    <ToggleGroupItem value="class">{t("roadColoringByClass")}</ToggleGroupItem>
                    <ToggleGroupItem value="avoidance">{t("roadColoringByAvoidance")}</ToggleGroupItem>
                  </ToggleGroup>
                </div>
              )}
              {colorable && byAvoidance && (
                <AvoidanceLevelChecks
                  levels={roadColoring.levels}
                  all={roadColoring.allLevels}
                  onCheck={roadColoring.onLevelCheck}
                />
              )}
              <div data-usage={t("listUsage")}>
                <List>
                  {listed.map((member) => (
                    // 凡例はON/OFFに関わらず開ける（OFFの間に「ONにすると何が出るか」を先に確かめられる）。
                    <OverlayLayerRow key={member.id} layer={member} handlers={handlers} onToggle={onToggle} />
                  ))}
                </List>
              </div>
              {colorable && byAvoidance && (
                <Button
                  variant="text"
                  size="sm"
                  className="self-end"
                  onClick={roadColoring.onOpenRoadTab}
                  usage={t("openRoadTabUsage")}
                >
                  {t("openRoadTab")}
                </Button>
              )}
            </>
          )
        )}
      </section>,
    ];
  });

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="float"
          size="mapCtrl"
          // 右の縦の列の1段と同じ大きさで、アイコンの下に名前を添える。件数と絞り込みの印は角に置く。
          className="relative flex-none rounded-sm"
          aria-label={listName}
          aria-description={[
            t("buttonDescription", { list: listName, count: String(shownCount) }),
            anyFiltered ? FILTERED_LABEL : undefined,
          ]
            .filter(Boolean)
            .join(tCommon("listSeparator"))}
          usage={t("buttonUsage")}
        >
          <LayersStackIcon />
          <MapCtrlLabel>{t("buttonShort")}</MapCtrlLabel>
          {shownCount > 0 && (
            <Badge variant="count" aria-hidden="true" className="absolute top-0 right-0.5">
              {shownCount}
            </Badge>
          )}
          {anyFiltered && <FilteredMark className="absolute top-0.5 left-1" />}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="start"
        aria-label={listName}
        scroll
        className={cn(FLOATING_PANEL_CLASS, "w-80")}
      >
        <p className={cn(textVariants({ variant: "body" }), "m-0 font-bold")}>{listName}</p>
        <Tabs value={tab} onValueChange={(value) => onTabChange(value as MapOverlayTab)}>
          <TabsList className="mt-1 mb-3">
            <TabsTrigger value="layers" usage={t("layersTabUsage")}>
              {t("layersTab")}
            </TabsTrigger>
            <TabsTrigger value="look" usage={t("lookTabUsage")}>
              {t("lookTab")}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="look">
            <MapLookSettings range={range} mapTheme={mapTheme} />
          </TabsContent>
          <TabsContent value="layers">
            <div className="flex flex-col gap-4">{groups}</div>
            <div className="mt-1.5 flex flex-wrap justify-end gap-1 pt-1.5 border-t border-border">
              <Button size="sm" onClick={onHideAllLayers} disabled={shownCount === 0} usage={t("hideAllUsage")}>
                <ClearAllLayersIcon />
                {t("hideAll")}
              </Button>
              <Button
                size="sm"
                onClick={onShowAllLegendRows}
                disabled={!anyLegendHidden}
                usage={t("clearFiltersUsage")}
              >
                <ClearAllFiltersIcon />
                {t("clearFilters")}
              </Button>
            </div>
          </TabsContent>
        </Tabs>
      </PopoverContent>
    </Popover>
  );
}
