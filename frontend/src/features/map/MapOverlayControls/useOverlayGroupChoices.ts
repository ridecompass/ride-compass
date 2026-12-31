"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { useStoredState } from "@/hooks/useStoredState";
import {
  MAP_OVERLAY_GROUP_INITIAL_ITEMS,
  mapOverlayGroupFor,
  type MapLayerId,
  type MapOverlayGroup,
} from "@/features/map/layers/mapLayers";
import type { OverlayLayerChip } from "./OverlayLayerRow";

// 利用者が開け閉めした群と、群ごとに一覧から外した項目は次の訪問でも保つ。▾の開閉は一時の確かめなので保たない。
const GROUP_COLLAPSED_STORAGE_KEY = "ridecompass:map-overlay-group-collapsed";
const HIDDEN_BY_GROUP_STORAGE_KEY = "ridecompass:map-overlay-hidden-by-group";

/** 群ごとに一覧から外した項目。項目を選んだことの無い群は持たず、並びの先頭から決まった数だけを並べる。 */
type HiddenByGroup = Readonly<Partial<Record<MapOverlayGroup, readonly MapLayerId[]>>>;

const NO_CHOICES: HiddenByGroup = {};

/** 利用者が開け閉めした群の、たたんでいるか。開け閉めしたことの無い群は持たない。 */
type CollapsedByGroup = Readonly<Partial<Record<MapOverlayGroup, boolean>>>;

const NO_COLLAPSED: CollapsedByGroup = {};

/** 群のたたみと、群ごとに一覧へ並べる項目の選び方。どちらも保存し、次の訪問でも保つ。開け閉めしたことの無い群は、地図に出している
 * 項目が無ければたたむ。一覧を開いたときに出していた群は、開いている間に項目を消してもその場ではたたまない（押した行が消えない）。 */
export function useOverlayGroupChoices(
  layers: readonly OverlayLayerChip[],
  open: boolean,
  onToggle: (id: MapLayerId, on: boolean) => void,
) {
  const t = useTranslations("map.stored");
  const [collapsedByGroup, setCollapsedByGroup] = useStoredState<CollapsedByGroup>(
    GROUP_COLLAPSED_STORAGE_KEY,
    t("collapsedGroups"),
    NO_COLLAPSED,
  );
  const shownGroups = new Set(layers.filter((layer) => layer.on).map(mapOverlayGroupFor));
  const [shownAtOpen, setShownAtOpen] = useState(shownGroups);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setShownAtOpen(shownGroups);
  }
  const [hiddenByGroup, setHiddenByGroup] = useStoredState<HiddenByGroup>(
    HIDDEN_BY_GROUP_STORAGE_KEY,
    t("unlistedItems"),
    NO_CHOICES,
  );

  function isCollapsed(group: MapOverlayGroup): boolean {
    return collapsedByGroup[group] ?? !(shownAtOpen.has(group) || shownGroups.has(group));
  }

  function setCollapsed(group: MapOverlayGroup, collapsed: boolean) {
    setCollapsedByGroup((prev) => ({ ...prev, [group]: collapsed }));
  }

  function hiddenIn(group: MapOverlayGroup, members: readonly OverlayLayerChip[]): readonly MapLayerId[] {
    return hiddenByGroup[group] ?? members.slice(MAP_OVERLAY_GROUP_INITIAL_ITEMS[group]).map((member) => member.id);
  }

  /** 一覧に並べるか。地図に出している項目は、外していても並べる（並べないと消す手段が無くなる）。 */
  function isListed(group: MapOverlayGroup, members: readonly OverlayLayerChip[], member: OverlayLayerChip): boolean {
    return member.on || !hiddenIn(group, members).includes(member.id);
  }

  /** 並べる・外すを切り替える。外す項目が地図に出ていれば消す。並べ直しても地図には出さない。 */
  function toggleListed(group: MapOverlayGroup, members: readonly OverlayLayerChip[], member: OverlayLayerChip) {
    const hidden = hiddenIn(group, members);
    const hiding = isListed(group, members, member);
    setHiddenByGroup((prev) => ({
      ...prev,
      [group]: hiding
        ? [...hidden.filter((id) => id !== member.id), member.id]
        : hidden.filter((id) => id !== member.id),
    }));
    if (hiding && member.on) onToggle(member.id, false);
  }

  return { isCollapsed, setCollapsed, isListed, toggleListed };
}
