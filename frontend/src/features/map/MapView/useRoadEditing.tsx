"use client";

import { useEffect, useRef, useState } from "react";

import { PEN_WIDTHS } from "@/features/map/MapView/useBandDrawing";
import { longitudeScale } from "@/lib/localPlane";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import palette from "@/types/generated/palette.json";
import type { Coordinates, DrawnLine, RideBand } from "@/types/route";

/** 必ず通る道1本。`number`は経由地の中の番号、`joins`は選んでいる候補がその道の通れない所を近くの道でつないだ数（分からなければnull）。 */
interface RoadOnMap {
  road: {
    id: number;
    points: readonly Coordinates[];
    line: readonly Coordinates[];
    drawn: readonly DrawnLine[];
  };
  number: number;
  joins: number | null;
}

/** 必ず通る道（通る順）と、地図で引く・直す操作の知らせ先。 */
export interface RoadEditing {
  roads: readonly RoadOnMap[];
  /** 新しい道を足せないか。 */
  full: boolean;
  /** 押した点`points`と直しの線`drawn`を道でつなぎ、番号`id`の道を置き換える（nullなら足す）。置いた道の番号を返し、つなげなければnull。 */
  connect: (points: readonly Coordinates[], drawn: readonly DrawnLine[], id: number | null) => Promise<number | null>;
  /** 番号`id`の道の向きを逆にして、つなぎ直す。 */
  reverse: (id: number) => Promise<number | null>;
  /** 道をつないでいる間か。つなげなかったときの知らせ（無ければnull）と、それを閉じる。 */
  connecting: boolean;
  failure: string | null;
  dismissFailure: () => void;
  remove: (id: number) => void;
  /** 最後に引いた道か最後の直しを取り消せるか・取り消す。 */
  canUndo: boolean;
  undo: () => void;
  clear: () => void;
}

/** 点`p`に一番近い`line`の点の番号。 */
function nearestIndex(line: readonly Coordinates[], p: Coordinates): number {
  const scale = longitudeScale(p.latitude);
  const distance = (q: Coordinates) => ((q.longitude - p.longitude) * scale) ** 2 + (q.latitude - p.latitude) ** 2;
  return line.reduce((best, q, i) => (distance(q) < distance(line[best]) ? i : best), 0);
}

/** 道を直すために引いた線を、道の走る向きに揃える（引いた線の終わりのほうが道の始まりに近ければ逆にする）。 */
function alongRoad(road: readonly Coordinates[], path: readonly Coordinates[]): Coordinates[] {
  return nearestIndex(road, path[0]) <= nearestIndex(road, path[path.length - 1]) ? [...path] : [...path].reverse();
}

/**
 * 描く間に、地図で必ず通る道を引く・直す操作。始まりと終わりを押すと間を道でつなぎ、選んだ道に細いペンで線を引くと、その線を
 * 通るようにつなぎ直す。つないだ道は`select`へ道の番号で知らせる。`selection`は地図での今の選び（入れている道具か選んでいるもの）で、
 * 待つ間にそれが変わったら、つないだ道を選ばない。変わったかは参照で見るので、選びを変えたときだけ別の値になるもの（選びの state）を渡す。
 */
export function useRoadEditing(
  roads: RoadEditing | undefined,
  drawing: boolean,
  selection: unknown,
  select: (id: number) => void,
) {
  // 引きかけの道の始まり。
  const [start, setStart] = useState<Coordinates | null>(null);
  const connecting = roads?.connecting ?? false;
  // 地図から道をつなぎに行ったか。描く間の外（一覧）でつなげなかった知らせは、地図に出さない。
  const [asked, setAsked] = useState(false);
  const failure = drawing && asked ? (roads?.failure ?? null) : null;
  // つなぐ口の応答は待った後に届くので、届いたときの描く間と選びを読む。
  const latest = useRef({ drawing, selection });
  useEffect(() => {
    latest.current = { drawing, selection };
  });
  const [wasDrawing, setWasDrawing] = useState(false);
  if (wasDrawing !== drawing) {
    setWasDrawing(drawing);
    setAsked(false);
    if (!drawing) setStart(null);
  }
  /** つなげなかった知らせを閉じる。 */
  const dismiss = () => {
    if (failure !== null) roads?.dismissFailure();
  };
  /** 引きかけの始まりを捨て、知らせを閉じる。選びを変えるたびに呼ぶ。 */
  const reset = () => {
    setStart(null);
    dismiss();
  };
  /** 道をつなぐ口へ送り、置いた道を選ぶ。待つ間に描く間を出た・別の道具や物を選んだなら、選ばない（その操作を上書きしない）。 */
  const connect = (job: Promise<number | null>) => {
    setAsked(true);
    const before = selection;
    void job.then((id) => {
      if (id === null || !latest.current.drawing || latest.current.selection !== before) return;
      reset();
      select(id);
    });
  };
  const list = roads?.roads ?? [];
  return {
    list,
    full: roads?.full ?? true,
    connecting,
    failure,
    /** 引きかけの道の始まり。 */
    start,
    dismiss,
    reset,
    /** 番号`id`の道。無ければnull。 */
    find: (id: number | null) => list.find(({ road }) => road.id === id)?.road ?? null,
    /** 道を選んでいる間に持つペン（細いペンを経由地の色で）。 */
    pen: { px: PEN_WIDTHS[0].px, color: palette.semantic.pin_waypoint },
    /** 地図の点`at`を押した（始まりを置くか、始まりとの間をつなぐ）。 */
    press: (at: Coordinates) => {
      if (connecting) return;
      if (start === null) return setStart(at);
      setStart(null);
      connect(roads!.connect([start, at], [], null));
    },
    /** 選んだ道`road`に引いた線`band`を通るように、つなぎ直す。 */
    redraw: (road: RoadOnMap["road"], band: RideBand) => {
      const line: DrawnLine = {
        line: alongRoad(road.line, band.path),
        half_m: Math.min(routeGenerateConfig.max_drawn_half_m, band.widthM / 2),
      };
      // 口が受ける直しの線の数を超えたら、古い直しから落とす。
      const drawn = [...road.drawn, line].slice(-routeGenerateConfig.max_road_points);
      connect(roads!.connect(road.points, drawn, road.id));
    },
    reverse: (id: number) => connect(roads!.reverse(id)),
    /** つなげなかった知らせ。地図の上に重ねる。 */
    alert: failure !== null && (
      <p
        role="alert"
        className="absolute top-(--map-ctrl-margin) left-1/2 z-(--z-map-detail) max-w-[70%] -translate-x-1/2 rounded-sm bg-surface px-3 py-2 text-danger-text shadow-float"
      >
        {failure}
      </p>
    ),
  };
}
