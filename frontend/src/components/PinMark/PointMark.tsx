import { originMarkColor, PIN_MARK_BACKGROUND, PinMark } from "@/components/PinMark/PinMark";
import { cn } from "@/lib/cn";
import type { PinRole } from "@/types/route";

/** 丸の径。数は px、`"mark"` は行の印の列の幅（`--spacing-mark`）。 */
export type PointMarkSize = number | "mark";

interface PointMarkProps {
  role: PinRole;
  /** 経由地の番号（地図のピンと同じ訪問の順）。 */
  label?: string;
  /** 出発地の印を、実際の位置（現在地か置いた地点）の色で出すか。 */
  originLocated: boolean;
  /** 丸の径。中の記号は径に合わせて描く。 */
  size?: PointMarkSize;
  className?: string;
}

/** 地点の一覧と探す小窓に出す、地図のピンと同じ図形の丸。同じものを2度描くと、片方だけ直したときにピンと違う見た目になる。 */
export default function PointMark({ role, label, originLocated, size = 18, className }: PointMarkProps) {
  const diameter = size === "mark" ? "var(--spacing-mark)" : `${size}px`;
  return (
    <span
      aria-hidden="true"
      className={cn("inline-flex flex-none items-center justify-center rounded-full shadow-float", className)}
      style={{ background: PIN_MARK_BACKGROUND, width: diameter, height: diameter }}
    >
      <PinMark
        role={role}
        label={label}
        size={`round(calc(${diameter} * 0.72), 1px)`}
        originColor={originMarkColor(originLocated)}
      />
    </span>
  );
}
