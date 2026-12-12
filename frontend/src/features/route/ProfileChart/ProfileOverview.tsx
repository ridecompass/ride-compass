"use client";

import { useTranslations } from "next-intl";
import { useRef, type PointerEvent, type ReactNode } from "react";

import { Button } from "@/components/ui/Button/Button";

import { PROFILE_VIEW_HEIGHT, PROFILE_VIEW_WIDTH, viewAround, type ProfileView } from "./profileScale";

interface ProfileOverviewProps {
  /** 横軸の長さ。 */
  widthKm: number;
  /** 図の幅に広げて見せている範囲。 */
  view: ProfileView;
  /** 見せる範囲を変える（nullで全体へ戻す）。 */
  onView: (view: ProfileView | null) => void;
  /** 全体の帯の中身（横軸の全体を0〜`PROFILE_VIEW_WIDTH`、縦を0〜`PROFILE_VIEW_HEIGHT`で描く）。 */
  children: ReactNode;
}

/** 道のりのグラフを広げている間に図の下へ出す、横軸の全体の細い帯と見ている範囲の枠、全体の表示へ戻すボタン。帯を横になぞると、
 * 範囲の長さを変えずに送る（枠の外を押すと、そこを真ん中にする）。縦のなぞりは板・パネルのスクロールへ渡す。 */
export default function ProfileOverview({ widthKm, view, onView, children }: ProfileOverviewProps) {
  const t = useTranslations("route.profile");
  // なぞっている間の、つかんだ所の範囲の左端からの距離。
  const grip = useRef<number | null>(null);
  const span = view.endKm - view.startKm;
  const xOf = (km: number) => (km / widthKm) * PROFILE_VIEW_WIDTH;

  function kmAt(event: PointerEvent<SVGSVGElement>): number {
    const rect = event.currentTarget.getBoundingClientRect();
    return rect.width > 0 ? ((event.clientX - rect.left) / rect.width) * widthKm : 0;
  }
  function moveTo(event: PointerEvent<SVGSVGElement>) {
    if (grip.current !== null) onView(viewAround(kmAt(event) - grip.current, 0, span, widthKm));
  }

  return (
    <div className="flex items-center gap-2">
      <svg
        aria-hidden="true"
        data-profile-overview
        viewBox={`0 0 ${PROFILE_VIEW_WIDTH} ${PROFILE_VIEW_HEIGHT}`}
        preserveAspectRatio="none"
        className="block h-6 min-w-0 flex-1 cursor-grab touch-pan-y rounded-sm bg-surface-2"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture?.(event.pointerId);
          const km = kmAt(event);
          grip.current = km >= view.startKm && km <= view.endKm ? km - view.startKm : span / 2;
          moveTo(event);
        }}
        onPointerMove={(event) => {
          if (event.buttons !== 0) moveTo(event);
        }}
        onPointerUp={() => (grip.current = null)}
        onPointerCancel={() => (grip.current = null)}
      >
        {children}
        {/* 見ている範囲の外を地の色で覆って沈め、範囲を枠で囲む。 */}
        <rect
          x={0}
          y={0}
          width={xOf(view.startKm)}
          height={PROFILE_VIEW_HEIGHT}
          className="fill-surface"
          opacity={0.6}
        />
        <rect
          x={xOf(view.endKm)}
          y={0}
          width={PROFILE_VIEW_WIDTH - xOf(view.endKm)}
          height={PROFILE_VIEW_HEIGHT}
          className="fill-surface"
          opacity={0.6}
        />
        <rect
          data-profile-window
          x={xOf(view.startKm)}
          y={0}
          width={xOf(view.endKm) - xOf(view.startKm)}
          height={PROFILE_VIEW_HEIGHT}
          fill="none"
          className="stroke-current text-foreground"
          strokeWidth={2}
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <Button variant="ghost" usage={t("showWholeUsage")} onClick={() => onView(null)}>
        {t("showWhole")}
      </Button>
    </div>
  );
}
