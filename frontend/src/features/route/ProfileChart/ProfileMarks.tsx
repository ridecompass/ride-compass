import { useTranslations } from "next-intl";
import { Fragment, useState, type CSSProperties, type RefObject } from "react";

import { pinMarkName } from "@/components/PinMark/PinMark";
import PointMark from "@/components/PinMark/PointMark";
import { useIsomorphicLayoutEffect } from "@/hooks/useIsomorphicLayoutEffect";
import { cn } from "@/lib/cn";
import { formatKm } from "@/lib/numberFormat";
import { formatJstHourMinute } from "@/lib/time";
import { mapDisplay } from "@/types/generated/mapDisplay";
import type { PinRole } from "@/types/route";

import { placeArrivalLabels, type Box, type LabelShift } from "./arrivalLabels";
import { PROFILE_VIEW_HEIGHT, PROFILE_VIEW_WIDTH, profileTextClass, type ProfileView } from "./profileScale";

/** 置いた経由地を通る所のルートの上の距離と、そこへ着く見込みの時刻（計画の時刻が欠けていればnull）。 */
export type ProfileWaypoint = { readonly km: number; readonly arrivalAt: Date | null };

/** 図の上に重ねる札。 */
const LABEL_CLASS = `px-0.5 tabular-nums bg-surface-2/75 text-foreground rounded-sm`;

/** 経由地の印の径（px）。着く時刻の札はその下に置く。 */
const WAYPOINT_MARK_PX = 18;

/** 現在地の丸の径（px）。 */
const PROGRESS_MARK_PX = 16;

/** 中心を変数`--at`の横の位置に置く印。端の地点でも印が図の縁を越えないよう、中心を図の内側へ半径（変数`--radius`）まで寄せる。 */
const INSIDE_CHART_CLASS = "left-[clamp(var(--radius),var(--at),calc(100%_-_var(--radius)))]";

/** `INSIDE_CHART_CLASS`の印を、径`sizePx`で横の位置`at`に置く変数。 */
const insideChart = (at: string, sizePx: number) =>
  ({ "--at": at, "--radius": `${sizePx / 2}px`, width: sizePx, height: sizePx }) as CSSProperties;

/** 縦の値の目盛り（0〜`PROFILE_VIEW_HEIGHT`の縦の位置と文字）。 */
export type ValueTick = { readonly y: number; readonly label: string };

interface ProfileMarksProps {
  /** 印を重ねる図の枠。着く時刻の札は、この枠の中で値の目盛りを避けて置く。 */
  chartRef: RefObject<HTMLDivElement | null>;
  /** 距離を描画の横座標へ。 */
  xOf: (km: number) => number;
  /** 図の幅に見せている範囲。外の経由地と現在地の印は出さない。 */
  view: ProfileView;
  waypoints: readonly ProfileWaypoint[];
  /** 走行中の現在地の距離（ルートの長さの中へ寄せたもの）。走行中でなければnull。 */
  travelledKm: number | null;
  progressMarkY: number | null;
  valueTicks: readonly ValueTick[];
  riding: boolean;
  /** ルートの終わりに置くピン（横軸より短いルートの終わりの距離と役）。無ければnull。 */
  end: { km: number; role: PinRole } | null;
}

/** 道のりの図の上に重ねる印と文字（経由地の番号・ルートの終わりのピン・現在地の丸・値の目盛り）。図の絵（SVG）は横へ伸ばして
 * 描くので、形の崩れる印と文字は図の上へ重ねた要素で出す。 */
export default function ProfileMarks({
  chartRef,
  xOf,
  view,
  waypoints,
  travelledKm,
  progressMarkY,
  valueTicks,
  riding,
  end,
}: ProfileMarksProps) {
  const t = useTranslations("route.profileChart");
  const tc = useTranslations("common");
  const tFigures = useTranslations("route.figures");
  const arrivals = waypoints.map(({ km, arrivalAt }) =>
    // 走り終えた経由地には時刻を添えない（見込みの時刻で、通った時刻ではない）。
    arrivalAt === null || (travelledKm !== null && km <= travelledKm)
      ? null
      : tFigures("arrival", { time: formatJstHourMinute(arrivalAt) }),
  );
  // 札の大きさは文字と文字の大きさで決まり、描いてからでないと分からないので、描いたあとに測って置き直す。
  const [shifts, setShifts] = useState<readonly LabelShift[]>([]);
  const layoutKey = `${view.startKm}-${view.endKm}|${riding}|${waypoints.map(({ km }, index) => `${km}:${arrivals[index]}`).join(",")}`;
  useIsomorphicLayoutEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const place = () => {
      const origin = chart.getBoundingClientRect();
      const relative = (rect: DOMRect): Box => ({
        left: rect.left - origin.left,
        right: rect.right - origin.left,
        top: rect.top - origin.top,
        bottom: rect.bottom - origin.top,
      });
      // 札は図の上に直に置くので、offsetLeft・offsetTop は図の中の動かす前の位置（transform を数えない）。
      const labels = [...chart.querySelectorAll<HTMLElement>("[data-arrival-label]")];
      const spots = labels.map((label) => ({
        centerX: label.offsetLeft,
        top: label.offsetTop,
        width: label.offsetWidth,
        height: label.offsetHeight,
      }));
      const obstacles = [...chart.querySelectorAll("[data-profile-text]")].map((text) =>
        relative(text.getBoundingClientRect()),
      );
      const placed = placeArrivalLabels(spots, { width: origin.width, height: origin.height }, obstacles);
      const next: LabelShift[] = waypoints.map(() => ({ x: 0, y: 0 }));
      labels.forEach((label, at) => {
        next[Number(label.dataset.arrivalLabel)] = placed[at];
      });
      setShifts((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(chart);
    return () => observer.disconnect();
  }, [layoutKey]);

  // 印は図の内側へ寄せて置くので、見せている範囲の外の地点は図の縁に寄った偽の位置に出てしまう。
  const inView = (km: number) => km >= view.startKm && km <= view.endKm;

  return (
    <>
      {waypoints.map(({ km }, index) => {
        if (!inView(km)) return null;
        const travelled = travelledKm !== null && km <= travelledKm;
        const arrival = arrivals[index];
        const left = `${(xOf(km) / PROFILE_VIEW_WIDTH) * 100}%`;
        // 測る前（初めの描画）は真下の真ん中に置く。置ける所が無ければ見せず、測り直せるよう大きさは残す。
        const shift = shifts[index] ?? { x: 0, y: 0 };
        return (
          <Fragment key={index}>
            <span
              role="img"
              aria-label={
                arrival === null
                  ? t("waypoint", { name: pinMarkName("waypoint", String(index + 1)), km: formatKm(km) })
                  : t("waypointArrival", {
                      name: pinMarkName("waypoint", String(index + 1)),
                      km: formatKm(km),
                      arrival,
                    })
              }
              className={cn(
                "pointer-events-none absolute top-1/2 flex -translate-x-1/2 -translate-y-1/2",
                INSIDE_CHART_CLASS,
              )}
              style={{
                ...insideChart(left, WAYPOINT_MARK_PX),
                opacity: travelled ? mapDisplay.route.opacities.travelled : undefined,
              }}
            >
              <PointMark role="waypoint" label={String(index + 1)} originLocated={false} size={WAYPOINT_MARK_PX} />
            </span>
            {/* 時刻は印の中ではなく図の上に置き、図の内側へ寄せても印の箱からはみ出さない。 */}
            {arrival !== null && (
              <span
                data-arrival-label={index}
                aria-hidden="true"
                className={cn(
                  "pointer-events-none absolute whitespace-nowrap",
                  shift.y === null && "invisible",
                  LABEL_CLASS,
                  profileTextClass(riding),
                )}
                style={{
                  left,
                  top: `calc(50% + ${WAYPOINT_MARK_PX / 2}px)`,
                  transform: `translate(calc(-50% + ${shift.x}px), ${shift.y ?? 0}px)`,
                }}
              >
                {arrival}
              </span>
            )}
          </Fragment>
        );
      })}
      {end !== null && inView(end.km) && (
        <span
          role="img"
          aria-label={pinMarkName(end.role)}
          className={cn(
            "pointer-events-none absolute top-1/2 flex -translate-x-1/2 -translate-y-1/2",
            INSIDE_CHART_CLASS,
          )}
          style={insideChart(`${(xOf(end.km) / PROFILE_VIEW_WIDTH) * 100}%`, WAYPOINT_MARK_PX)}
        >
          <PointMark role={end.role} originLocated={false} size={WAYPOINT_MARK_PX} />
        </span>
      )}
      {travelledKm !== null && progressMarkY !== null && inView(travelledKm) && (
        <span
          role="img"
          aria-label={tc("here")}
          data-progress="mark"
          className={cn(
            "pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 border-3 border-white rounded-full bg-accent shadow-float",
            INSIDE_CHART_CLASS,
          )}
          style={{
            ...insideChart(`${(xOf(travelledKm) / PROFILE_VIEW_WIDTH) * 100}%`, PROGRESS_MARK_PX),
            top: `${(progressMarkY / PROFILE_VIEW_HEIGHT) * 100}%`,
          }}
        />
      )}
      {valueTicks.map((tick) => (
        <span
          key={tick.label}
          data-profile-text
          className={cn("pointer-events-none absolute left-1 -translate-y-1/2", LABEL_CLASS, profileTextClass(riding))}
          style={{ top: `${(tick.y / PROFILE_VIEW_HEIGHT) * 100}%` }}
        >
          {tick.label}
        </span>
      ))}
    </>
  );
}
