import { BumpyRoadIcon, CarTunnelIcon, type MapIconComponent } from "@/components/ui/icons/icons";
import { FootpathIcon, MountainIcon, WindIcon } from "@/components/ui/icons/lucideIcons";
import { cn } from "@/lib/cn";
import type { HardSpot } from "@/types/route";

const ICONS: Record<HardSpot["kind"], MapIconComponent> = {
  walk: FootpathIcon,
  slip: BumpyRoadIcon,
  climb: MountainIcon,
  headwind: WindIcon,
  tunnel: CarTunnelIcon,
};

/** 難所の種類の丸い印。小さくても形が読めるよう、中の線はアイコンの既定より太くする。 */
export function HardSpotMark({ kind, size, pressed }: { kind: HardSpot["kind"]; size: number; pressed: boolean }) {
  const Icon = ICONS[kind];
  return (
    <span
      aria-hidden="true"
      className={cn(
        "box-border inline-flex flex-none items-center justify-center rounded-full border-[1.5px] border-background bg-warning-strong text-background [&_svg]:[stroke-width:2.6]",
        pressed && "ring-2 ring-accent",
      )}
      style={{ width: size, height: size }}
    >
      <Icon size={size * 0.64} />
    </span>
  );
}
