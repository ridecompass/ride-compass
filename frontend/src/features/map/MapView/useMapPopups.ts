import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { SelectedRouteSegment } from "@/types/route";
import type { Facility } from "@/components/MapPopup/facilityRows";
import { REGULATION_TAB } from "@/components/MapPopup/MapPopupParts";
import { useStoredState } from "@/hooks/useStoredState";
import type { RoadTrackRow } from "@/lib/mapDisplay/roadTracks";
import type { RoadAtProperties } from "@/features/map/MapView/roadFacts";

/** 地図の座標の並び（押した物の形）。 */
export type Shape = readonly [number, number][];

/** 小窓が指す地点と、押した物の形（引けなければnull）。どの小窓もこれだけで置く。 */
export interface PopupTarget {
  lngLat: [number, number];
  shape: Shape | null;
}

/**
 * 地図の小窓に出している中身。小窓はいつも1つで、最後に押した物の中身を出す。点と道は押して開き、区間は選んでいる区間から導く
 * （区間を選んでいて、押して開いた中身が無ければ区間の中身）。`segment`は開いた中身が属する、選んでいる区間で、区間の選びが
 * 変わったら閉じる。`shape`は押した物の形で、寄せるアイコンはこれへ寄せる。
 */
export type MapPopup =
  /** 押した所に描かれている点。区間を選んでいる間に開いたら`segment`はその区間で、区間の中身へ戻れる。 */
  | {
      kind: "point";
      lngLat: [number, number];
      facilities: readonly Facility[];
      shape: Shape;
      segment: SelectedRouteSegment | null;
    }
  /** 押した道。`tracks`は押した道の線が入る凡例の行の全部（地図の道の色と道の種類の名前。先頭が地図の線の色）。 */
  | {
      kind: "road";
      lngLat: [number, number];
      properties: RoadAtProperties;
      tracks: readonly RoadTrackRow[];
      shape: Shape;
      segment: null;
    }
  /** 押した所（何も無い所・道）。 */
  | { kind: "spot"; lngLat: [number, number]; shape: Shape; segment: null }
  /** 選んでいる区間（中身はページが描く）。 */
  | { kind: "segment"; segment: SelectedRouteSegment };

/** 小窓のタブの選びを残す鍵（次に開いた小窓も、閉じたときと同じタブで開く）。 */
const TAB_STORAGE_KEY = "ridecompass:segment-detail-tab";

/** 押して開く中身（区間の中身は選びから導くので持たない）。 */
type OpenedPopup = Exclude<MapPopup, { kind: "segment" }>;

/** 地図を押した手続き（`mapTaps.ts`）が小窓を開く・閉じる口。地図を作るときに一度だけ結ぶので、どれも同じ関数のまま変わらない。 */
export interface MapPopupControls {
  /** 点を開く。区間を選んでいれば、区間の選びを残し、区間の中身へ戻れる。 */
  openPoint: (lngLat: [number, number], facilities: readonly Facility[], shape: Shape) => void;
  /** 道を開き、区間の選びを外す。 */
  openRoad: (road: Pick<Extract<MapPopup, { kind: "road" }>, "lngLat" | "properties" | "tracks" | "shape">) => void;
  /** 押した所（何も無い所・道）の地点の小窓を開き、区間の選びを外す。 */
  openSpot: (lngLat: [number, number]) => void;
  /** 小窓を閉じ、区間の選びを外す。 */
  close: () => void;
  /** 地図で押して選んだ区間`selection`の小窓を、置いたら地図を寄せて見せる（グラフで選んだ区間は呼ばない）。 */
  revealSelected: (selection: SelectedRouteSegment) => void;
}

/**
 * 地図の小窓の状態と、開く・閉じる手続き。選択の持ち主（`selectionOwner`）が変わると、押して開いた中身を閉じる。
 * 小窓を地図へ載せるのは`features/map/MapView/useMapPopupMount.tsx: useMapPopupMount`で、地図を作るeffectより後に呼ぶ。
 */
export function useMapPopups(
  selectionOwner: string | null,
  selectedRouteSegment: SelectedRouteSegment | null,
  onRouteSegmentSelect: (selection: null) => void,
) {
  const t = useTranslations();
  const [opened, setOpened] = useState<OpenedPopup | null>(null);
  const [tab, setTab] = useStoredState(TAB_STORAGE_KEY, t("route.segment.tabs"), "road");
  // 地図を寄せて小窓の中身（線と、規制のタブなら番号の印）を見せる要求の向けた先（開いた中身か、選んだ区間）。地図で押して開いたときと、
  // 規制のタブへ選び直したときに立て、今の小窓がその先のときだけ果たす（閉じた・替わった小窓への要求は果たさない）。グラフで選んだ区間では
  // 立てない（なぞるたびに地図が跳ぶと、見ていた所を見失う）。
  const [revealFor, setRevealFor] = useState<OpenedPopup | SelectedRouteSegment | null>(null);
  // 持ち主が変わったら、押して開いた中身を閉じる。区間の選びが変わったら、その区間に属さない中身を閉じる（選んだ区間の中身を出す）。
  const [seen, setSeen] = useState({ selectionOwner, selectedRouteSegment });
  if (seen.selectionOwner !== selectionOwner || seen.selectedRouteSegment !== selectedRouteSegment) {
    setSeen({ selectionOwner, selectedRouteSegment });
    if (seen.selectionOwner !== selectionOwner || opened?.segment !== selectedRouteSegment) setOpened(null);
  }
  const segmentPopup = useMemo<MapPopup | null>(
    () => (selectedRouteSegment === null ? null : { kind: "segment", segment: selectedRouteSegment }),
    [selectedRouteSegment],
  );
  const shown: MapPopup | null = opened ?? segmentPopup;
  const shownFor = opened ?? selectedRouteSegment;

  // 手続きは地図のイベントから呼ばれるので、いまの値を参照で読む。
  const latest = useRef({ selectedRouteSegment, onRouteSegmentSelect });
  useEffect(() => {
    latest.current = { selectedRouteSegment, onRouteSegmentSelect };
  });

  const controls = useMemo<MapPopupControls>(() => {
    const deselect = () => {
      if (latest.current.selectedRouteSegment !== null) latest.current.onRouteSegmentSelect(null);
    };
    return {
      openPoint: (lngLat, facilities, shape) =>
        setOpened({ kind: "point", lngLat, facilities, shape, segment: latest.current.selectedRouteSegment }),
      openRoad: (road) => {
        const next: OpenedPopup = { kind: "road", ...road, segment: null };
        setOpened(next);
        setRevealFor(next);
        deselect();
      },
      openSpot: (lngLat) => {
        setOpened({ kind: "spot", lngLat, shape: [lngLat], segment: null });
        deselect();
      },
      close: () => {
        setOpened(null);
        deselect();
      },
      revealSelected: setRevealFor,
    };
  }, []);

  /** 点の小窓から、選んでいる区間の中身へ戻る。 */
  const backToSegment = useCallback(() => setOpened(null), []);

  /** 小窓のタブを選び直す。規制のタブなら、地図を寄せて線と番号の印を見せる。 */
  const chooseTab = useCallback(
    (next: string) => {
      setTab(next);
      if (next === REGULATION_TAB) setRevealFor(shownFor);
    },
    [setTab, shownFor],
  );
  /** 寄せて見せる要求を果たした。 */
  const revealed = useCallback(() => setRevealFor(null), []);

  return {
    shown,
    controls,
    backToSegment,
    tab,
    chooseTab,
    reveal: revealFor !== null && revealFor === shownFor,
    revealed,
  };
}
