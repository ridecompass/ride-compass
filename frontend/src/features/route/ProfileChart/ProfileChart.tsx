"use client";

import { useTranslations } from "next-intl";
import { useId, useRef, type ComponentProps, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

import { cn } from "@/lib/cn";
import { DISTANCE_SHOWN, formatKm, roundToDigits } from "@/lib/numberFormat";
import { pointAlongSegment } from "@/lib/routeDistance";
import { mapDisplay } from "@/types/generated/mapDisplay";
import palette from "@/types/generated/palette.json";
import type { PinRole, SelectedRouteSegment } from "@/types/route";

import ProfileMarks, { type ProfileWaypoint, type ValueTick } from "./ProfileMarks";
import { columnAtKm, PROFILE_VIEW_HEIGHT, PROFILE_VIEW_WIDTH, selectedPoint, type ProfileScale } from "./profileScale";
import { useProfileGesture } from "./useProfileGesture";

/** 矢印キー1回で動く距離（全長に対する割合）。 */
const KEY_STEP_RATIO = 0.01;

interface ProfileChartProps {
  scale: ProfileScale;
  /** 図の名前。押せる図では、動かすとその地点を地図に出すことを添える。 */
  label: string;
  /** 図の高さ（CSS の長さ）。 */
  height: string;
  /** 読み上げない図（同じ横軸の段の、名前のある図の下に並べる帯）。押せる図でも、なぞる操作だけを受ける。 */
  decorative?: boolean;
  /** 押せる図の使い方の文のうち、図の読み方。選ぶ操作の文は後ろに足す。 */
  usage: string;
  selected: SelectedRouteSegment | null;
  /** なぞる・押して離すと、その地点の区間を選ぶ。無ければ押せない見るだけの図にする。 */
  onSelect?: (selection: SelectedRouteSegment) => void;
  /** 走行中の現在地のルートの上の距離。印を引き、始点からそこまでを走り終えた区間として薄める。 */
  progressKm?: number | null;
  /** 現在地の丸い印の縦の位置（0〜`PROFILE_VIEW_HEIGHT`）。無ければ丸い印を出さない。 */
  progressMarkY?: number | null;
  /** 置いた経由地（置いた順）。縦の線と、地図のピンと同じ番号の印と、着く見込みの時刻を出す。走り終えた経由地は薄める。 */
  waypoints?: readonly ProfileWaypoint[];
  /** 図の中身（`scale.xOf`の横座標と、0〜`PROFILE_VIEW_HEIGHT`の縦座標で描く）。 */
  children: ReactNode;
  /** 縦の値の目盛り（0〜`PROFILE_VIEW_HEIGHT`の縦の位置と文字）。図の左の端に重ねる。 */
  valueTicks?: readonly ValueTick[];
  /** 走行中の地図の下の図。目盛りの文字を大きくする。 */
  riding?: boolean;
  /** ルートが横軸より短いとき、終わりに置く地図と同じピンの役。無ければピンを置かない（縦の線は引く）。 */
  endRole?: PinRole | null;
}

/** 道のりに沿った図の枠。横が距離で、選んだ区間の帯・走行中の現在地・動かした地点の線を中身の上に引く。1本の指（マウス）で横に
 * なぞるか押して離すと、その距離の地点を選ぶ（選ばない操作は`features/route/ProfileChart/useProfileGesture.ts: useProfileGesture`が
 * 決める）。 */
/** 図の中で`url(#…)`から引く id。`useId`の綴りは記号を含みうるので、英数字だけにする。 */
export function useSvgId(): string {
  return `profile${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
}

type ProfileBandProps = ComponentProps<"rect"> & { from: number; to: number; min?: number };

/** 図の縦いっぱいに塗る、横座標`from`から`to`まで。短くても`min`の幅は塗る。 */
export function ProfileBand({ from, to, min = 0, ...props }: ProfileBandProps) {
  return <rect x={from} y={0} width={Math.max(to - from, min)} height={PROFILE_VIEW_HEIGHT} {...props} />;
}

export default function ProfileChart({
  scale,
  label,
  height,
  decorative = false,
  usage,
  selected,
  onSelect,
  progressKm = null,
  progressMarkY = null,
  waypoints = [],
  children,
  valueTicks = [],
  riding = false,
  endRole = null,
}: ProfileChartProps) {
  const t = useTranslations("route.profileChart");
  const clipId = useSvgId();
  const pointerHandlers = useProfileGesture();
  const chartRef = useRef<HTMLDivElement>(null);
  const { columns, routeKm, widthKm, view, xOf } = scale;
  if (routeKm <= 0) return null;
  const endsEarly = routeKm < widthKm;
  const clampX = (x: number) => Math.min(PROFILE_VIEW_WIDTH, Math.max(0, x));
  // ルートが横軸より短いときは、地をルートのある所にだけ敷き、終わりより右の空きをデータの欠けに見せない。
  const groundStartX = clampX(xOf(0));
  const groundEndX = clampX(xOf(routeKm));

  // 線を引く地点。図で選んでも地図で押しても、選んだ地点を区間の道なりの形に当てた所。
  const picked = selectedPoint(columns, selected);
  const selectedColumn = picked?.column;
  const cursorKm = picked?.km ?? null;
  const positionKm = cursorKm ?? 0;
  const travelledKm = progressKm === null ? null : Math.min(routeKm, Math.max(0, progressKm));
  // 走り終えた所と残りの境の横座標。広げた範囲の外にある現在地は図の端に寄せ、2つの切り抜きで図の幅をちょうど覆う。
  const travelledX = travelledKm === null ? 0 : clampX(xOf(travelledKm));

  function selectAt(km: number) {
    // 横軸が候補より長いとき、候補の終わりより右は終点として選び、線も終点に引く。
    const clamped = Math.min(routeKm, Math.max(0, km));
    const hit = columnAtKm(columns, clamped);
    if (hit === null) return;
    const [longitude, latitude] = pointAlongSegment(hit.column.segment, hit.fraction);
    onSelect?.({ segment: hit.column.segment, latitude, longitude });
  }

  function kmAtPointer(event: PointerEvent<SVGSVGElement>): number {
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0;
    return view.startKm + ratio * (view.endKm - view.startKm);
  }

  function handleKeyDown(event: KeyboardEvent<SVGSVGElement>) {
    const step = routeKm * KEY_STEP_RATIO;
    const targets: Partial<Record<string, number>> = {
      ArrowRight: positionKm + step,
      ArrowLeft: positionKm - step,
      Home: 0,
      End: routeKm,
    };
    const next = targets[event.key];
    if (next === undefined) return;
    event.preventDefault();
    selectAt(next);
  }

  const picking = onSelect === undefined ? {} : pointerHandlers((event) => selectAt(kmAtPointer(event)));
  const naming = decorative
    ? { "aria-hidden": true }
    : onSelect === undefined
      ? { role: "img", "aria-label": label }
      : {
          role: "slider",
          tabIndex: 0,
          "aria-label": t("slider", { label }),
          "data-usage": t("sliderUsage", { usage }),
          "aria-valuemin": 0,
          "aria-valuemax": roundToDigits(routeKm, DISTANCE_SHOWN.digits),
          "aria-valuenow": roundToDigits(positionKm, DISTANCE_SHOWN.digits),
          "aria-valuetext": t("position", { km: formatKm(positionKm) }),
          onKeyDown: handleKeyDown,
        };

  return (
    <div ref={chartRef} className={cn("relative rounded-sm", !endsEarly && "bg-surface-2")}>
      <svg
        viewBox={`0 0 ${PROFILE_VIEW_WIDTH} ${PROFILE_VIEW_HEIGHT}`}
        preserveAspectRatio="none"
        // 押せる図は縦のなぞりだけをブラウザ（板・パネルのスクロール）へ渡し、横の動きは地点を選ぶ操作に使う。見るだけの図は
        // どの動きもブラウザへ渡さない。
        className="block w-full touch-none data-[pickable=true]:touch-pan-y data-[pickable=true]:cursor-crosshair rounded-sm"
        style={{ height }}
        data-pickable={onSelect !== undefined}
        {...naming}
        {...picking}
      >
        {endsEarly && <ProfileBand from={groundStartX} to={groundEndX} className="fill-current text-surface-2" />}
        {selectedColumn !== undefined && (
          <ProfileBand
            from={xOf(selectedColumn.startKm)}
            to={xOf(selectedColumn.endKm)}
            min={2}
            fill={palette.semantic.inspected}
            opacity={0.25}
          />
        )}
        {travelledKm === null ? (
          children
        ) : (
          <>
            <defs>
              <clipPath id={`${clipId}-travelled`}>
                <rect x={0} y={0} width={travelledX} height={PROFILE_VIEW_HEIGHT} />
              </clipPath>
              <clipPath id={`${clipId}-ahead`}>
                <rect x={travelledX} y={0} width={PROFILE_VIEW_WIDTH - travelledX} height={PROFILE_VIEW_HEIGHT} />
              </clipPath>
              <filter id={`${clipId}-gray`}>
                <feColorMatrix type="saturate" values="0" />
              </filter>
            </defs>
            {/* 走り終えた所は色を抜いて薄め、残りは元の色のまま描く。 */}
            <g
              data-progress="travelled"
              clipPath={`url(#${clipId}-travelled)`}
              filter={`url(#${clipId}-gray)`}
              opacity={mapDisplay.route.opacities.travelled}
            >
              {children}
            </g>
            <g data-progress="ahead" clipPath={`url(#${clipId}-ahead)`}>
              {children}
            </g>
          </>
        )}
        {waypoints.map(({ km }, index) => (
          <line
            key={index}
            data-waypoint={index + 1}
            x1={xOf(km)}
            x2={xOf(km)}
            y1={0}
            y2={PROFILE_VIEW_HEIGHT}
            className="stroke-current text-muted-strong"
            strokeWidth={1}
            strokeDasharray="3 2"
            vectorEffect="non-scaling-stroke"
            opacity={travelledKm !== null && km <= travelledKm ? mapDisplay.route.opacities.travelled : undefined}
          />
        ))}
        {endsEarly && (
          <line
            x1={xOf(routeKm)}
            x2={xOf(routeKm)}
            y1={0}
            y2={PROFILE_VIEW_HEIGHT}
            className="stroke-current text-foreground"
            strokeWidth={1.5}
            vectorEffect="non-scaling-stroke"
          />
        )}
        {/* 現在地の線は文字の色で引き、青は地図の現在地と同じ丸い印だけに使う。 */}
        {travelledKm !== null && (
          <line
            data-progress="position"
            x1={xOf(travelledKm)}
            x2={xOf(travelledKm)}
            y1={0}
            y2={PROFILE_VIEW_HEIGHT}
            className="stroke-current text-foreground"
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
          />
        )}
        {cursorKm !== null && (
          <line
            x1={xOf(cursorKm)}
            x2={xOf(cursorKm)}
            y1={0}
            y2={PROFILE_VIEW_HEIGHT}
            stroke={palette.semantic.inspected}
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
      <ProfileMarks
        chartRef={chartRef}
        xOf={xOf}
        view={view}
        waypoints={waypoints}
        travelledKm={travelledKm}
        progressMarkY={progressMarkY}
        valueTicks={valueTicks}
        riding={riding}
        end={endsEarly && endRole !== null ? { km: routeKm, role: endRole } : null}
      />
    </div>
  );
}
