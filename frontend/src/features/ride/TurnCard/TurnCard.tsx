import { TurnArrow, turnLabel } from "@/components/TurnArrow/TurnArrow";
import { formatAlongDistance } from "@/lib/geoDistance";
import type { TurnShape } from "@/components/TurnArrow/turnShape";
import type { RouteTurn } from "@/types/route";
import { useTranslations } from "next-intl";
import { leading, tone, typeRole, weight } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";
import { elevation, shape as corner, surface } from "@/components/ui/surface";

interface TurnCardProps {
  direction: RouteTurn["direction"];
  distanceM: number;
  shape: TurnShape;
}

/** 走行モードの間、地図の上に出す次に曲がる所。曲がる所の絵と距離だけを出し、向きの言葉は読み上げの名前で伝える。 */
export default function TurnCard({ direction, distanceM, shape }: TurnCardProps) {
  const t = useTranslations("ride");
  const label = turnLabel(direction);
  const distance = formatAlongDistance(distanceM);
  return (
    <div
      role="status"
      aria-label={t("turnCard", { distance, label })}
      className={cn("flex items-center gap-2 px-3 py-2", surface.accent, corner.panel, elevation.float, tone.onAccent)}
    >
      <TurnArrow shape={shape} size={52} />
      <span className={cn(typeRole.glanceSmall, "tabular-nums", leading.none, weight.bold)}>{distance}</span>
    </div>
  );
}
