"use client";

import { Button, buttonVariants, MapCtrlLabel } from "@/components/ui/Button/Button";
import { cardVariants } from "@/components/ui/Card/Card";
import { StreetViewIcon } from "@/components/ui/icons/lucideIcons";
import { cn } from "@/lib/cn";
import { onAndroid, streetViewUrl, type StreetViewAim } from "@/lib/streetViewUrl";
import { typeRole } from "@/components/ui/Text/Text";
import { line, shape } from "@/components/ui/surface";

/** 地図の右の列の、Street View の矢印を出す・しまうボタン。 */
export function StreetViewAimButton({
  aiming,
  disabled,
  onToggle,
}: {
  aiming: boolean;
  /** 地図の見えている所がまだ分からない間。 */
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <Button
      variant="mapCtrl"
      size="mapCtrl"
      aria-label="街並み（ストリートビューの地点と向きを決める）"
      aria-pressed={aiming}
      usage="地図の真ん中に矢印を出します。点をつまんで地点を、輪の白い丸を回して向きを決め、その地点と向きでストリートビューを開けます。もう一度押すとしまいます。"
      className={cn(aiming && line.active)}
      disabled={disabled}
      onClick={onToggle}
    >
      <StreetViewIcon />
      <MapCtrlLabel>街並み</MapCtrlLabel>
    </Button>
  );
}

/** 矢印を出している間の帯: 決め方の文と、やめる・開く。 */
export function StreetViewAimBar({ aim, onEnd }: { aim: StreetViewAim; onEnd: () => void }) {
  return (
    <div
      role="group"
      aria-label="ストリートビューの地点と向き"
      className={cn(
        cardVariants({ variant: "float" }),
        cn(
          typeRole.body,
          "pointer-events-auto flex w-[min(20rem,calc(100cqw-1.5rem-var(--map-ctrl-margin)-var(--map-ctrl-column-width)))] flex-col gap-2 p-3",
          shape.panel,
        ),
      )}
    >
      <p>青い点で場所、白い丸で向きを決めます。</p>
      <div className="flex justify-between gap-2">
        <Button variant="secondary" usage="矢印をしまいます。" onClick={onEnd}>
          やめる
        </Button>
        {/* 押す前に決まったリンクにする（押してから開くと、iPhone の Safari が新しい窓を止め、Android の Chrome がアプリを開かない）。 */}
        <a
          href={streetViewUrl(aim, onAndroid())}
          target="_blank"
          rel="noopener noreferrer"
          data-usage="矢印の地点と向きの Street View を、別のタブ（スマホでは Google マップのアプリ）で開きます。"
          className={buttonVariants({ variant: "primary" })}
        >
          ストリートビューを開く
        </a>
      </div>
    </div>
  );
}
