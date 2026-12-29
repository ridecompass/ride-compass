import { BumpyRoadIcon, CarTunnelIcon, StairsIcon, type MapIconComponent } from "@/components/ui/icons/icons";
import { BanIcon, BarrierIcon, ElevatorIcon, FootpathIcon } from "@/components/ui/icons/lucideIcons";
import { cn } from "@/lib/cn";
import type { HardSpot } from "@/types/route";

const DISMOUNT_ICONS: Record<NonNullable<HardSpot["dismount"]>, MapIconComponent> = {
  carry: StairsIcon,
  cycle_barrier: BarrierIcon,
  locked: BanIcon,
  closed: BanIcon,
  elevator: ElevatorIcon,
};
const KIND_ICONS: Record<HardSpot["kind"], MapIconComponent> = {
  walk: FootpathIcon,
  slip: BumpyRoadIcon,
  tunnel: CarTunnelIcon,
};

/** 難所の丸い印。降りる所は、何で降りるかまで形で見分ける。小さくても形が読めるよう、中の線はアイコンの既定より太くする。 */
export function HardSpotMark({ spot, size, pressed }: { spot: HardSpot; size: number; pressed: boolean }) {
  const Icon = spot.dismount ? DISMOUNT_ICONS[spot.dismount] : KIND_ICONS[spot.kind];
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
